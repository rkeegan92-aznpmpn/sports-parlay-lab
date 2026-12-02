"""Test process and browser setup shared by the fixture workflows."""
import os
import base64
from contextlib import closing, contextmanager
from pathlib import Path
import signal
import sqlite3
import subprocess
import urllib.request


FIXTURE_PASSWORD = 'simulated-browser-admin-password-only'
FIXTURE_AUTH = 'Basic ' + base64.b64encode(('admin:' + FIXTURE_PASSWORD).encode()).decode()


def fixture_page(browser, **options):
    return browser.new_page(extra_http_headers={'Authorization': FIXTURE_AUTH, 'X-Parlay-Action': '1'}, **options)


def fixture_urlopen(url, **options):
    return urllib.request.urlopen(urllib.request.Request(url, headers={'Authorization': FIXTURE_AUTH}), **options)


def fixture_node_options(app):
    return '--experimental-strip-types --import ' + (app / 'tests/e2e/provider-loader.mjs').as_uri()


def chromium_path():
    configured = os.environ.get('CHROMIUM_PATH')
    if configured:
        return configured
    if os.name == 'nt':
        for var in ('ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA'):
            directory = os.environ.get(var)
            if directory:
                edge = Path(directory) / 'Microsoft/Edge/Application/msedge.exe'
                if edge.is_file():
                    return str(edge)
    return '/usr/bin/chromium' if Path('/usr/bin/chromium').is_file() else None


def stop_fixture_process(child):
    if os.name == 'nt':
        # The app runner also starts Next and optionally a collector.
        subprocess.run(['taskkill', '/pid', str(child.pid), '/t', '/f'],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    else:
        child.send_signal(signal.SIGTERM)
    child.wait(timeout=10)


@contextmanager
def fixture_db(file):
    # sqlite3's transaction context commits or rolls back without closing the handle.
    with closing(sqlite3.connect(file)) as db, db:
        yield db
