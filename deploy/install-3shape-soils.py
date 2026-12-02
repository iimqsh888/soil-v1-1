#!/usr/bin/env python3
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HOST = '3shape.cc'
REPO = 'https://github.com/iimqsh888/soil-v1-1.git'
REF = '62c5e456bc767f0fba9123af10c6c4759034f874'
BASE = Path('/var/www/soils')
CURRENT = BASE / 'current'
MARKER = '# SOILS /soils/ mount'

def run(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.PIPE)

def check(path, body=False):
    args = ['curl', '-sS', '--max-time', '12', '--resolve', HOST + ':443:127.0.0.1']
    args += ['-f'] if body else ['-o', '/dev/null', '-w', '%{http_code}']
    return run(*args, 'https://' + HOST + path)

def find_vhost(dump):
    result = []
    for path in re.findall(r'^# configuration file (/[^\n:]+):$', dump, re.M):
        file = Path(path).resolve()
        source = file.read_text()
        boundaries = list(re.finditer(r'(?m)^\s*server\s*\{', source))
        for i, start in enumerate(boundaries):
            end = boundaries[i+1].start() if i+1 < len(boundaries) else len(source)
            block = source[start.end():end]
            names = re.findall(r'(?m)^[ \t]*server_name[ \t]+([^;]+);', block)
            matched = [HOST in name.split() for name in names]
            if any(matched) and re.search(r'(?m)^[ \t]*listen[ \t]+(?:(?:\S+:)?443)(?:[ \t;])', block):
                result.append((file, source, start.end(), block))
    candidates = { (item[0], item[2]):item for item in result }
    if len(candidates) != 1:
        raise RuntimeError('Expected exactly one active Nginx HTTPS server block for ' + HOST)
    return next(iter(candidates.values()))

def deploy():
    if os.geteuid() != 0:
        raise RuntimeError('Run using the existing root terminal.')
    homepage = check('/')
    if not homepage.startswith(('2', '3')):
        raise RuntimeError('Existing HTTPS homepage returned ' + homepage)
    file, source, insert_at, block = find_vhost(run('nginx', '-T'))
    fragment_needed = MARKER not in block
    if fragment_needed and (re.search(r'(?m)^\s*location\s+[^\n{]*?/soils(?:[/\s{]|$)', block)
                            or check('/soils/') not in {'404', '410'}):
        raise RuntimeError('/soils/ is already in use. Existing configuration was kept.')
    if not fragment_needed and not CURRENT.is_symlink():
        raise RuntimeError('The existing SOILS route has no managed current symlink.')
    if os.path.lexists(CURRENT) and not CURRENT.is_symlink():
        raise RuntimeError('The SOILS current location already exists as a non-symlink.')
    old_target = os.readlink(CURRENT) if CURRENT.is_symlink() else None
    releases = BASE / 'releases'
    releases.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='soils-source-') as work:
        repo = Path(work) / 'repo'
        run('git', 'init', '-q', str(repo))
        run('git', '-C', str(repo), 'fetch', '-q', '--depth=1', REPO, REF)
        run('git', '-C', str(repo), 'checkout', '-q', '--detach', 'FETCH_HEAD')
        if run('git', '-C', str(repo), 'rev-parse', 'HEAD').strip() != REF:
            raise RuntimeError('Unexpected source revision')
        fragment = (repo / 'deploy/nginx-soils.conf').read_text()
        release = releases / REF
        if not release.exists():
            staging = Path(tempfile.mkdtemp(prefix='.stage-', dir=releases))
            shutil.copytree(repo / 'site/dist', staging, dirs_exist_ok=True)
            for member in staging.rglob('*'):
                member.chmod(0o755 if member.is_dir() else 0o644)
            staging.chmod(0o755)
            staging.rename(release)
    if not (release / 'index.html').is_file():
        raise RuntimeError('Release missing index.html')
    backups = BASE / 'backups'
    backups.mkdir(mode=0o700, exist_ok=True)
    backup_fd, backup_path = tempfile.mkstemp(prefix='nginx-', suffix='.conf', dir=backups)
    os.close(backup_fd)
    backup = Path(backup_path)
    shutil.copyfile(file, backup)

    def switch(target):
        with tempfile.TemporaryDirectory(prefix='.switch-', dir=BASE) as work:
            link = Path(work) / 'current'
            link.symlink_to(target)
            link.replace(CURRENT)

    switched = modified = False
    try:
        switch(release)
        switched = True
        if fragment_needed:
            if file.read_text() != source:
                raise RuntimeError('Nginx configuration changed while staging. Retry after checking it.')
            added = '\n    ' + MARKER + '\n' + ''.join('    '+line+'\n' for line in fragment.splitlines())
            modified = True
            file.write_text(source[:insert_at] + added + source[insert_at:])
        run('nginx', '-t')
        run('systemctl', 'reload', 'nginx')
        if '<title>SOILS' not in check('/soils/', True):
            raise RuntimeError('SOILS page did not match the published content')
        if check('/') != homepage:
            raise RuntimeError('Existing homepage HTTP status changed')
        for path in ('deployment.json', 'abi/SoilAge.json', 'skill.md'):
            check('/soils/' + path, True)
    except Exception:
        if modified:
            shutil.copyfile(backup, file)
        if switched:
            if old_target:
                switch(old_target)
            else:
                CURRENT.unlink(missing_ok=True)
        run('nginx', '-t')
        run('systemctl', 'reload', 'nginx')
        raise
    print('PASS https://' + HOST + '/soils/ | existing home HTTP ' + homepage)
    print('Backup:', backup)

if __name__ == '__main__':
    try:
        deploy()
    except Exception as error:
        print('Deployment stopped:', error, file=sys.stderr)
        if isinstance(error, subprocess.CalledProcessError):
            print(error.stderr, file=sys.stderr)
        sys.exit(1)
