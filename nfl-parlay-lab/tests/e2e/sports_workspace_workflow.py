"""Browser navigation, paper ledger, and settlement with SIMULATED quotes only."""
import datetime
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
from zoneinfo import ZoneInfo
from playwright.sync_api import expect, sync_playwright
from platform_support import (FIXTURE_AUTH, FIXTURE_PASSWORD, chromium_path, fixture_db,
                              fixture_node_options, fixture_urlopen, stop_fixture_process)

app = Path(__file__).resolve().parents[2]
folder = tempfile.mkdtemp(prefix='parlay-e2e-workspaces-')
base = 'http://127.0.0.1:3023'
db_path = str(Path(folder) / 'parlay.db')
kickoff = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=1)).isoformat()
env = {
    **os.environ, 'DB_PATH': db_path, 'ODDS_API_KEY': '', 'PROPLINE_API_KEY': '', 'FANDUEL_API_KEY': '',
    'PARLAY_ADMIN_PASSWORD': FIXTURE_PASSWORD, 'PARLAY_PUBLIC_ORIGIN': '', 'PARLAY_CACHE_ONLY': '1',
    'COLLECTOR_ENABLED': '0', 'REQUIRE_PERSISTENT_DB': '0', 'NODE_ENV': 'production',
    'PARLAY_E2E_FIXTURES': '1', 'PARLAY_E2E_PAPER': '1', 'PARLAY_E2E_PAPER_OFFSET': '0',
    'PARLAY_E2E_PAPER_KICKOFF': kickoff, 'NODE_OPTIONS': fixture_node_options(app),
}
markets = {
    'NFL': ('football_nfl', 'player_pass_yds', 'passing_yards'),
    'NBA': ('basketball_nba', 'player_points', 'points'),
    'MLB': ('baseball_mlb', 'pitcher_strikeouts', 'strikeouts'),
    'MMA': ('mma_ufc', 'player_significant_strikes', 'significant_strikes'),
}
links = {'Sports dashboard': '/sports', 'NFL Parlay Lab': '/', **{
    f'{sport} Parlay Lab': f'/sports/{sport.lower()}' for sport in ('NBA', 'MLB', 'MMA')
}}
child = None
log = open(Path(folder) / 'server.log', 'w', encoding='utf-8')


def start():
    global child
    child = subprocess.Popen(['node', 'scripts/run-app.mjs', 'start', '--hostname', '127.0.0.1', '--port', '3023'],
                             cwd=app, env=env, stdout=log, stderr=subprocess.STDOUT)
    for _ in range(120):
        try:
            with fixture_urlopen(base + '/api/health', timeout=2) as response:
                assert json.load(response)['database'] == 'ready'
                return
        except (urllib.error.URLError, TimeoutError):
            pass
        if child.poll() is not None:
            raise AssertionError('Workspace fixture server exited')
        time.sleep(.1)
    raise AssertionError('Workspace fixture server did not start')


def seed_snapshots():
    now = int(time.time() * 1000)
    observed = datetime.datetime.fromtimestamp((now - 60000) / 1000, datetime.timezone.utc).isoformat()
    with fixture_db(db_path) as db:
        day = datetime.datetime.fromisoformat(kickoff).astimezone(ZoneInfo('America/New_York')).date()
        db.execute('INSERT INTO cache VALUES (?,?,?)', (
            'provider:nflverse:game-schedule',
            f'season,week,gameday,home_team,away_team\n{day.year},13,{day},CHI,SEA\n', now,
        ))
        utc_date = datetime.datetime.fromtimestamp(now / 1000, datetime.timezone.utc)
        nba_season = utc_date.year - (utc_date.month < 6)
        for parity, team_id in enumerate((2737, 2738)):
            roster = [{'id': f'nba:{i+100}', 'name': f'simulatedplayer{i}'} for i in range(parity, 32, 2)]
            db.execute('INSERT INTO cache VALUES (?,?,?)', (
                f'nba-roster:v1:{nba_season}:{team_id}', json.dumps(roster), now,
            ))
        for sport, (sport_key, market, stat) in markets.items():
            events = []
            for i in range(32):
                player = f'SIMULATED Player {i}'
                home = player if sport == 'MMA' else f'SIMULATED Home {i}'
                away = f'SIMULATED Away {i}'
                if sport == 'NFL':
                    home, away = 'Chicago Bears', 'Seattle Seahawks'
                if sport == 'NBA':
                    home, away = ('Atlanta Hawks', 'Boston Celtics')[::1 if i % 2 == 0 else -1]
                event = {'id': str(i + 100), 'sport_key': sport_key, 'commence_time': kickoff,
                         'home_team': home, 'away_team': away}
                result = {**event, 'status': 'final', 'stats': [
                    {'stat_type': stat, 'player_name': player, 'stat_value': 4,
                     **({'player_id': f'nba:{i+100}'} if sport == 'NBA' else {})},
                    *([{'stat_type': 'completed_rounds', 'stat_value': 3},
                       {'stat_type': 'went_distance', 'stat_value': 1}] if sport == 'MMA' else []),
                ]}
                db.execute('INSERT INTO cache VALUES (?,?,?)',
                           (f"sports-paper-stats:v1:{sport}:{event['id']}", json.dumps(result), now))
                bookmakers = []
                for book in ('fanduel', 'prizepicks', 'underdog'):
                    rounds = sport == 'MMA' and book == 'fanduel'
                    outcome = {'name': 'Over', 'description': '' if rounds else player,
                               'point': 2.5, 'player_team': home, 'price': -110, 'payout_multiplier': 1,
                               'dfs_odds_type': 'standard'}
                    if sport == 'NFL' and i % 2:
                        outcome['player_team'] = away
                    if sport == 'NBA':
                        outcome['player_id'] = f'nba:{i+100}'
                    outcomes = [outcome]
                    if sport == 'NBA' and book != 'fanduel' and i == 31:
                        outcomes += [{**outcome, 'name': 'Under', 'point': 4.5}]
                    if sport == 'NBA' and book == 'prizepicks' and i == 31:
                        outcomes += [{**outcome, 'point': 5.5, 'dfs_odds_type': 'demon', 'line_type': 'alternate'}]
                    bookmakers.append({'key': book, 'markets': [
                        {'key': 'total_rounds' if rounds else market, 'last_update': observed, 'outcomes': outcomes},
                    ]})
                events.append({**event, 'bookmakers': bookmakers})
            if sport == 'MMA':
                card = {'path': '/event/test', 'title': 'Simulated fight card',
                        'start': int(datetime.datetime.fromisoformat(kickoff).timestamp() * 1000),
                        'bouts': [f'simulatedaway{i}:simulatedplayer{i}' for i in range(32)]}
                db.execute('INSERT INTO cache VALUES (?,?,?)', ('sports-schedule:ufc-cards:v1', json.dumps([card]), now))
            db.execute('INSERT INTO cache VALUES (?,?,?)',
                       (f'sports-slate:v1:{sport}', json.dumps({'fetchedAt': observed, 'data': events}), now))


def footer(page):
    return page.get_by_role('navigation', name='Parlay Lab workspaces')


def verify_footer(page, active):
    for label, href in links.items():
        link = footer(page).get_by_role('link', name=label, exact=True)
        expect(link).to_have_attribute('href', href)
        if label == active:
            expect(link).to_have_attribute('aria-current', 'page')
        else:
            assert link.get_attribute('aria-current') is None


def open_sport(page, sport):
    if sport == 'NFL':
        # The NFL home shares the sports builder; the legacy research tools remain optional.
        footer(page).get_by_role('link', name='NFL Parlay Lab', exact=True).click()
        expect(page).to_have_url(base + '/')
        expect(page.get_by_role('heading', name='NFL Parlay Lab', exact=True)).to_be_visible()
        expect(page.get_by_role('navigation', name='NFL workspace sections')).to_be_visible()
        expect(page.get_by_role('button', name='Free data + manual odds', exact=True)).to_have_count(0)
        page.get_by_role('button', name='Advanced NFL research (optional)', exact=True).click()
        expect(page.get_by_role('button', name='Free data + manual odds', exact=True)).to_be_visible()
        expect(page.get_by_role('button', name='Paper Betting', exact=True)).to_be_visible()
        page.get_by_role('button', name='Back to NFL picks', exact=True).click()
        expect(page.get_by_role('heading', name='NFL Parlay Lab', exact=True)).to_be_visible()
        verify_footer(page, 'NFL Parlay Lab')
        footer(page).get_by_role('link', name='Sports dashboard', exact=True).click()
        expect(page).to_have_url(base + '/sports')
        verify_footer(page, 'Sports dashboard')
        return
    footer(page).get_by_role('link', name=f'{sport} Parlay Lab', exact=True).click()
    expect(page).to_have_url(f'{base}/sports/{sport.lower()}')
    expect(page.get_by_role('heading', name=f'{sport} Parlay Lab', exact=True)).to_be_visible()
    verify_footer(page, f'{sport} Parlay Lab')
    sections = page.get_by_role('navigation', name=f'{sport} workspace sections')
    for label, fragment in [('Ticket builder', 'ticket-builder'), ('Paper ticket tracking', 'paper-ticket-history')]:
        sections.get_by_role('link', name=label, exact=True).click()
        expect(page).to_have_url(f'{base}/sports/{sport.lower()}#{fragment}')
        expect(page.locator(f'#{fragment}')).to_be_visible()
    signin = page.get_by_role('link', name='Administrator sign-in')
    expect(signin).to_have_attribute('href', f'/api/admin?next={sport.lower()}')
    signin.click()
    expect(page).to_have_url(f'{base}/sports/{sport.lower()}')


try:
    start()
    seed_snapshots()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=chromium_path(), headless=True, args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 412, 'height': 915},
                                extra_http_headers={'Authorization': FIXTURE_AUTH})
        page.goto(base + '/sports')
        verify_footer(page, 'Sports dashboard')
        wallet = 1000
        for sport in markets:
            open_sport(page, sport)
            history = page.get_by_role('region', name=f'{sport} paper history')
            if sport == 'NFL':
                page.get_by_label('Picks', exact=True).select_option('4')
                selector = page.get_by_label('Game selection', exact=True)
                selector.select_option('one')
                expect(page.locator('#generate-ticket-reason')).to_contain_text('exactly one upcoming game')
                games = page.get_by_role('group', name='Upcoming matchups').get_by_role('checkbox')
                games.first.check()
                expect(games.nth(1)).to_be_disabled()
                expect(page.get_by_role('button', name='Generate Ticket', exact=True)).to_be_disabled()
                selector.select_option('all')
            for book, count, card in [('FanDuel', 4, 'Safer'), ('PrizePicks', 2, 'Entry 1'), ('Underdog', 3, 'Entry 1')]:
                page.get_by_label('Book', exact=True).select_option(label=book)
                page.get_by_label('Picks', exact=True).select_option(str(count))
                if book == 'Underdog':
                    page.get_by_label('Entry format', exact=True).select_option('flex')
                generate = page.get_by_role('button', name='Generate Ticket', exact=True)
                try:
                    expect(generate).to_be_enabled()
                except AssertionError as error:
                    reason = page.locator('#generate-ticket-reason').text_content(timeout=1000)
                    raise AssertionError(f'{sport} {book}: {reason}') from error
                generate.click()
                expect(page.get_by_text(f'Generated 4 {count}-pick tickets from cached odds.', exact=True)).to_be_visible()
                option = page.get_by_role('article', name=card, exact=True)
                expect(option.get_by_role('listitem')).to_have_count(count)
                expect(option).to_contain_text('SIMULATED')
                option.get_by_role('button', name='Save Paper Ticket', exact=True).click()
                expect(page.get_by_text('Paper ticket saved.', exact=True)).to_be_visible()
                wallet -= 10
                expect(history).to_contain_text(f'Shared virtual funds available ${wallet:,.2f}')
                option.get_by_role('button', name='Save Paper Ticket', exact=True).click()
                expect(page.get_by_text('Paper ticket already saved.', exact=True)).to_be_visible()
                expect(history).to_contain_text(f'Shared virtual funds available ${wallet:,.2f}')
                expect(history.get_by_role('article')).to_have_count(1)
            if sport == 'NBA':
                page.get_by_label('Book', exact=True).select_option(label='PrizePicks')
                page.get_by_label('Picks', exact=True).select_option('2')
                board = page.get_by_role('region', name='Player projections')
                board.get_by_label('Compare both platforms').check()
                query = board.get_by_role('searchbox')
                query.fill('Player 31')
                expect(board.get_by_label('SIMULATED Player 31 · player points · Higher 5.5', exact=True)).to_be_disabled()
                lower = board.get_by_label('SIMULATED Player 31 · player points · Lower 4.5', exact=True)
                expect(lower).to_have_count(2)
                lower.first.check()
                query.fill('Player 28')
                board.get_by_label('SIMULATED Player 28 · player points · Higher 2.5', exact=True).first.check()
                board.get_by_role('button', name='Save selected projections').click()
                expect(history.get_by_role('article')).to_have_count(2)
                wallet -= 10
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            if sport != 'NFL':
                page.get_by_role('link', name='Back to sports dashboard', exact=True).click()
                expect(page).to_have_url(base + '/sports')

        dashboard = page.get_by_role('navigation', name='Sports', exact=True)
        for sport in markets:
            dashboard.get_by_role('button', name=re.compile(f'^{sport}')).click()
            target = page.get_by_role('link', name=f'Open {sport} Parlay Lab', exact=True)
            expect(target).to_have_attribute('href', links[f'{sport} Parlay Lab'])
            target.click()
            expect(page).to_have_url(base + links[f'{sport} Parlay Lab'])
            footer(page).get_by_role('link', name='Sports dashboard', exact=True).click()

        page.goto(base + '/sports/nfl')
        expect(page).to_have_url(base + '/')
        assert page.request.get(base + '/sports/unknown').status == 404
        assert page.request.get(base + '/api/admin?next=https://invalid.example', max_redirects=0).headers['location'] == '/'
        with fixture_db(db_path) as db:
            assert db.execute("SELECT COUNT(*) FROM paper_ledger WHERE kind='stake'").fetchone()[0] == 13
        stop_fixture_process(child)
        child = None
        env['PARLAY_E2E_PAPER_OFFSET'] = str(2 * 3600000)
        start()
        page.goto(base + '/sports')
        for sport in markets:
            open_sport(page, sport)
            history = page.get_by_role('region', name=f'{sport} paper history')
            for book in ('FanDuel', 'PrizePicks', 'Underdog'):
                page.get_by_label('Book', exact=True).select_option(label=book)
                count = 2 if sport == 'NBA' and book == 'PrizePicks' else 1
                expect(history.get_by_role('article')).to_have_count(count)
                history.get_by_role('button', name='Check paper results', exact=True).click()
                expect(history.get_by_text('Paper result check complete.', exact=True)).to_be_visible()
                expect(history.get_by_role('heading', name='Win', exact=False)).to_have_count(count)
        with fixture_db(db_path) as db:
            assert db.execute("SELECT COUNT(*) FROM paper_settlements WHERE status='win'").fetchone()[0] == 13
            assert db.execute("SELECT COUNT(*) FROM request_limits WHERE bucket LIKE 'provider:%'").fetchone()[0] == 0

        # Exercise the browser CSRF path with the browser's own Origin and the
        # application's request headers.
        page = browser.new_page(viewport={'width': 412, 'height': 915},
                                http_credentials={'username': 'admin', 'password': FIXTURE_PASSWORD, 'origin': base})
        page.goto(base + '/api/admin?next=sports')
        expect(page).to_have_url(base + '/sports')
        practice = page.get_by_role('region', name='Practice tickets')
        balance = 1000
        for sport in markets:
            for book in ('FanDuel', 'PrizePicks', 'Underdog'):
                page.goto(base + ('/sports' if sport == 'NFL' else f'/sports/{sport.lower()}'))
                page.get_by_label('Book', exact=True).select_option(label=book)
                page.get_by_role('button', name='Demo mode', exact=True).click()
                expect(practice).to_contain_text(f'Practice balance ${balance:,.2f}')
                practice.get_by_role('button', name='Generate practice ticket').click()
                tickets = practice.get_by_role('article')
                expect(tickets).to_have_count(4)
                saved_labels = []
                for index in range(4 if sport == 'NBA' and book == 'FanDuel' else 1):
                    ticket = tickets.nth(index)
                    label = ticket.get_by_role('heading').inner_text()
                    ticket.get_by_role('button', name='Save practice ticket').click()
                    balance -= 10
                    saved_labels.append(label)
                    expect(ticket.get_by_text('Practice ticket saved.', exact=True)).to_be_visible()
                    expect(practice).to_contain_text(f'Practice balance ${balance:,.2f}')
                    expect(practice.get_by_text(f'Demo · {label} · $10.00', exact=True)).to_be_visible()
                page.reload()
                expect(page.get_by_role('button', name='Demo mode', exact=True)).to_have_attribute('aria-pressed', 'true')
                expect(page.get_by_label('Book', exact=True)).to_have_value(book.lower())
                expect(practice).to_contain_text(f'Practice balance ${balance:,.2f}')
                for label in saved_labels:
                    expect(practice.get_by_text(f'Demo · {label} · $10.00', exact=True)).to_be_visible()

        page.goto(base + '/sports/nba')
        page.get_by_role('button', name='Demo mode', exact=True).click()
        practice.get_by_role('button', name='Generate practice ticket').click()
        ticket = practice.get_by_role('article').last
        endpoint = base + '/api/sports/practice'
        assert page.request.post(endpoint, headers={'Origin': 'https://untrusted.example'}, data={}).status == 403
        assert browser.new_context().request.post(endpoint, headers={'Origin': base}, data={}).status == 401
        for status, content_type, body, message in (
            (401, 'application/json', '{"error":"Administrator sign-in required."}', 'Sign in as administrator'),
            (403, 'application/json', '{"error":"Request origin or action is not allowed."}', 'trusted HTTPS preview'),
            (200, 'text/html', '<html>Private tunnel sign-in</html>', 'private preview returned a sign-in page'),
            (503, 'application/json', '{"error":"Practice ticket could not be saved."}', 'Practice ticket could not be saved.'),
        ):
            page.route(endpoint, lambda route: route.fulfill(status=status, content_type=content_type, body=body))
            ticket.get_by_role('button', name='Save practice ticket').click()
            expect(ticket.get_by_role('alert')).to_contain_text(message)
            expect(practice).to_contain_text(f'Practice balance ${balance:,.2f}')
            page.unroute(endpoint)
        ticket.get_by_role('button', name='Save practice ticket').click()
        expect(ticket.get_by_role('status')).to_contain_text('already saved')
        expect(practice).to_contain_text(f'Practice balance ${balance:,.2f}')

        page.get_by_label('Book', exact=True).select_option(label='PrizePicks')
        page.get_by_label('Picks', exact=True).select_option('2')
        page.get_by_role('button', name='Manual projections', exact=True).click()
        for index, direction in enumerate(('Over', 'Under'), 1):
            practice.get_by_label('Player', exact=True).fill(f'Test player {index}')
            practice.get_by_label('Event or matchup').fill(f'Test event {index}')
            practice.get_by_label('Team or fighter').fill(f'Test team {index}')
            practice.get_by_label('Direction').select_option(direction)
            practice.get_by_label('Projection', exact=True).fill('12.5')
            practice.get_by_role('button', name='Add projection').click()
        practice.get_by_role('button', name='Generate practice ticket').click()
        practice.get_by_role('button', name='Save practice ticket').first.click()
        expect(practice.get_by_text('Practice ticket saved.', exact=True)).to_be_visible()
        balance -= 10
        expect(practice).to_contain_text(f'Practice balance ${balance:,.2f}')
        expect(practice.get_by_text('Manual · Entry 1 · $10.00', exact=True)).to_be_visible()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        for sport in ('NBA','MLB','MMA'):
            for book in ('FanDuel','PrizePicks','Underdog'):
                page.goto(f'{base}/sports/{sport.lower()}')
                page.get_by_label('Book', exact=True).select_option(label=book)
                page.get_by_role('button', name='Demo mode', exact=True).click()
                row = practice.locator('details').filter(has_text=re.compile(r'^Demo')).first
                row.locator('summary').click()
                row.get_by_role('button', name='Grade with simulated results').click()
                expect(row).to_contain_text('Practice return $0.00')
                page.reload()
                expect(practice.locator('details').filter(has_text=re.compile(r'^Demo.*loss')).first).to_be_visible()
        with fixture_db(db_path) as db:
            assert db.execute("SELECT COUNT(*), SUM(stake_cents) FROM sports_practice_tickets").fetchone() == (16, 16000)
            assert db.execute("SELECT COUNT(*) FROM sports_practice_grades").fetchone()[0] == 9
            assert db.execute("SELECT COUNT(*) FROM paper_wagers").fetchone()[0] == 13
            assert db.execute("SELECT COUNT(*) FROM request_limits WHERE bucket LIKE 'provider:%'").fetchone()[0] == 0
        browser.close()
    print('PASS: 12 simulated sportsbook workflows, 16 practice saves across all sports and books, balance, reload, replay, and visible failure handling.')
finally:
    if child and child.poll() is None:
        stop_fixture_process(child)
    log.close()
    shutil.rmtree(folder)
