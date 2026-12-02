"""Exercise the production API boundary with an isolated simulated database."""
import json
import os
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from platform_support import FIXTURE_AUTH, FIXTURE_PASSWORD, chromium_path, fixture_db, fixture_node_options, stop_fixture_process

app = Path(__file__).resolve().parents[2]
folder = tempfile.mkdtemp(prefix='parlay-e2e-security-')
base = 'http://127.0.0.1:3022'
db_path = str(Path(folder) / 'parlay.db')
env = {**os.environ, 'DB_PATH': db_path, 'ODDS_API_KEY': '',
       'PROPLINE_API_KEY': 'propline_e2e_fixture', 'FANDUEL_API_KEY': '',
       'PARLAY_ADMIN_PASSWORD': FIXTURE_PASSWORD, 'PARLAY_PUBLIC_ORIGIN': '',
       'PARLAY_CACHE_ONLY': '1', 'COLLECTOR_ENABLED': '0', 'REQUIRE_PERSISTENT_DB': '0',
       'NODE_ENV': 'production', 'PARLAY_E2E_FIXTURES': '1',
       'NODE_OPTIONS': fixture_node_options(app)}


def call(path, method='GET', body=None, **headers):
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    try:
        response = urllib.request.urlopen(request, timeout=5)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        return response.status, response.headers, json.load(response)


log = open(Path(folder) / 'server.log', 'w')
child = subprocess.Popen(['node', 'scripts/run-app.mjs', 'start', '--hostname', '127.0.0.1', '--port', '3022'],
                         cwd=app, env=env, stdout=log, stderr=subprocess.STDOUT)
try:
    for _ in range(120):
        try:
            if call('/api/health')[0] == 200:
                break
        except urllib.error.URLError:
            pass
        if child.poll() is not None:
            raise AssertionError('Security fixture server exited')
        time.sleep(.1)
    else:
        raise AssertionError('Security fixture server did not start')

    assert call('/api/health')[2] == {'database': 'ready', 'service': 'sports-parlay-lab'}
    assert call('/api/admin')[0] == 401 and call('/api/admin')[1]['WWW-Authenticate'].startswith('Basic ')
    assert call('/api/sports/odds?sport=NBA')[0] == 200
    for path in ('/api/sports/paper', '/api/paper', '/api/saved', '/api/pick6-batch',
                 '/api/fanduel', '/api/first-quarter', '/api/research-options', '/api/markets',
                 '/api/research', '/api/quote-comparisons'):
        assert call(path, 'POST', {})[0] == 401, path
        assert call(path, 'POST', {}, Authorization=FIXTURE_AUTH, Origin='https://cross-origin.invalid')[0] == 403, path

    odds = '/api/sports/odds?sport=NBA'
    assert call(odds, 'POST')[0] == 401
    assert call(odds, 'POST', Authorization=FIXTURE_AUTH, Origin='https://cross-origin.invalid')[0] == 403
    assert call(odds, 'POST', Authorization=FIXTURE_AUTH)[0] == 403
    refresh = call(odds, 'POST', Authorization=FIXTURE_AUTH, Origin=base)
    assert refresh[0] == 200 and 'cache-only' in refresh[2]['error'], refresh[2]
    assert call('/api/tickets', Authorization=FIXTURE_AUTH)[0] == 403
    assert call('/api/first-quarter?status=0', Authorization=FIXTURE_AUTH)[0] == 403
    assert call('/api/sports/paper?sport=NBA')[0] == 401
    assert call('/api/sports/paper?sport=NBA', Authorization=FIXTURE_AUTH)[0] == 200

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=chromium_path(), headless=True, args=['--no-sandbox'])
        context = browser.new_context(http_credentials={'username': 'admin', 'password': FIXTURE_PASSWORD, 'origin': base})
        page = context.new_page()
        page.goto(base + '/sports')
        page.get_by_role('link', name='Administrator sign-in').click()
        expect(page.get_by_text('Shared virtual funds available $1,000.00', exact=False)).to_be_visible()
        assert page.evaluate("fetch('/api/sports/paper?sport=NBA').then(response => response.status)") == 200
        assert 'cache-only' in page.evaluate("fetch('/api/sports/odds?sport=NBA', {method:'POST'}).then(response => response.json())")['error']
        browser.close()

    with fixture_db(db_path) as db:
        assert db.execute('SELECT COUNT(*) FROM paper_wagers').fetchone()[0] == 0
        assert db.execute('SELECT SUM(amount_cents) FROM paper_ledger').fetchone()[0] == 100000
        assert db.execute("SELECT COUNT(*) FROM request_limits WHERE bucket LIKE 'provider:%'").fetchone()[0] == 0
        window = int(time.time() * 1000) // 60000 * 60000
        db.execute("INSERT OR REPLACE INTO request_limits VALUES ('admin:write', ?, 90)", (window,))
    limited = call('/api/sports/paper', 'POST', {}, Authorization=FIXTURE_AUTH, Origin=base)
    assert limited[0] == 429 and int(limited[1]['Retry-After']) > 0
    print('PASS: production authentication, cross-origin protection, private history, durable rate limit and cache-only provider protection.')
finally:
    if child.poll() is None:
        stop_fixture_process(child)
    log.close()
    shutil.rmtree(folder)
