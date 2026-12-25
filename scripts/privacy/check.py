#!/usr/bin/env python3
"""Offline distribution checks. Run from the Factory repository root.

source BASE [HEAD]    Check BASE..HEAD and the final tree. Use - for all ancestors.
ci                    Check the GitHub push or pull request event.
tar REV FILE [PREFIX] Check an exact Git tar or gzip-compressed Git tar.
clean ARCH            Check a fresh, tracked build checkout before packaging.
record-deb ARCH       Record the newly built guest in RUNNER_TEMP.
guest ARCH            Print the verified guest digest for the host producer.
record-host ARCH      Record the successful host producer's output.
verify ARCH           Recheck receipts, package contents and upload inventory.

FACTORY_PRIVACY_DENY_FILE may name an absolute, private, external UTF-8 file
with one literal per line. Diagnostics deliberately omit input and tool output.
"""
from hashlib import sha256
from io import BytesIO
from pathlib import Path, PurePosixPath
import json
import os
import re
import stat
import subprocess
import sys
import tarfile
import tempfile
import zipfile
import zlib

ROOT = Path.cwd().resolve()
MIB = 1024 * 1024
MAX_BLOB = 64 * MIB
MAX_PACKAGE = 1024 * MIB
MAX_TREE = 512 * MIB
POLICY = 'scripts/privacy/reviewed-media.json'
HISTORY_POLICY = 'scripts/privacy/reviewed-history.json'
HISTORY_SHA256 = 'b8327563b01d7d78e0f2e306056c6a61730e023aec90ff94e486d95f2daaaccf'
HISTORY = {}
HEX = re.compile(r'[0-9a-f]{64}')
OID = re.compile(r'[0-9a-f]{40}(?:[0-9a-f]{24})?')
MEDIA = {'.svg', '.png', '.webp', '.gif', '.mp4'}
REJECT = re.compile(r'(?i)(?:^|/)(?:\.env[^/]*|\.npmrc|\.netrc|\.ssh|\.aws|\.gnupg|\.data|\.git|\.?(?:credentials?|secrets?)(?:\.[^/]*)?|config\.toml|hosts\.yml|auth\.json|session\.json|id_(?:rsa|dsa|ecdsa|ed25519)|\.git-credentials|\.docker/config\.json)(?:/|$)|\.(?:pem|p12|pfx|key|kdbx|sqlite3?|db|log|bak|swp|deb|exe|dmg|tar|tgz|gz|bz2|xz|zst|zip|7z|rar|jar|pdf|jpg|jpeg|avif|ico|bmp|tiff?|mov|mkv|mp3|wav)$')
# Preserve the token-like check even for mismatched delimiters. For other
# quoted literals, count twelve characters without crossing the closing quote.
# Bound the repeated escape-aware group even on very large input lines.
QUOTED_VALUE = (
    r'(?:[\x22\x27][A-Za-z0-9._~+/=-]{12,}[\x22\x27]|'
    r'(?P<quote>[\x22\x27])(?:\\[^\r\n]|(?!(?P=quote))[^\\\r\n]){12}[^\r\n]*(?P=quote))')
SECRET = re.compile(r'-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|glpat-|npm_|AIza)[A-Za-z0-9_-]{16,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\beyJ[\w-]{12,}\.eyJ[\w-]{10,}\.[\w-]{10,}|(?i:\bX-Engineer-Token[ \t]*:[ \t]*[0-9a-f]{64}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{12,}|\b(?:PASSWORD|API_KEY|ACCESS_TOKEN|CLIENT_SECRET)=[A-Za-z0-9._~+/=-]{12,})')
PRIVATE = re.compile(r'(?i)(?:/(?:home|Users)/[\w.-]+|[a-z]:[\\/]+Users[\\/]+[\w.-]+|/mnt/[a-z]/Users/[\w.-]+|/(?:root|private/var/folders)/[\w.-]+|(?:https?|ssh|git|(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*)://(?:[^\s/?#\x22\x27<>]+@|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|\[(?:fc|fd|fe80)|[\w.-]+\.(?:internal|corp|lan|local)(?![\w-]|\.[\w-]))|\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b)')
EMAIL = re.compile(r'(?i)(?<![\w.+-])[\w.+-]+@(?:[\w-]+\.)+[a-z]{2,}\b')
LOCAL_DOMAIN = re.compile(r'(?:^|\.)(?:local|localhost|localdomain|internal|intranet|private|lan|home|corp|invalid|arpa)$')
# Keep field, option and parameter names aligned with the focused-test redactor.
CREDENTIAL_NAME = (
    r'(?:(?:access|refresh|auth|bearer|session|identity|id|api|private|personalAccess|security)[_-]?)?token|'
    r'(?:client|app|consumer|api|signing)[_-]?secret|password|passwd|secret|api[_-]?key|signature|credential')
# A new field cannot supply the value of an empty assignment on the preceding line.
# A compact '=' can be token padding. Require a complete quoted value on that line.
NEXT_FIELD = (
    rf'(?:{CREDENTIAL_NAME})[ \t]*[:=]|'
    r'[\w.-]+(?:[ \t]+[:=]|=[ \t]*(?P<field_quote>[\x22\x27`])[^\r\n]*?(?P=field_quote))|'
    r'[\x22\x27][\w.-]+[\x22\x27]\s*[:=]')
# Preserve quoted punctuation and avoid treating property access or calls as bare values.
CREDENTIAL_FIELD = re.compile(
    rf'(?i)\b(?:{CREDENTIAL_NAME})[\x22\x27]?\s*[:=](?![=>])[^\S\r\n]*'
    rf'(?:[\r\n]\s*(?!{NEXT_FIELD}))?'
    r'(?:' + QUOTED_VALUE + r'|[a-z0-9_~+/-]{12,}={0,2}(?=$|[\s,;\]}\x22\x27`]))')
CREDENTIAL_ARGUMENT = re.compile(
    rf'(?i)(?:[?&#](?:{CREDENTIAL_NAME}|key|auth)[ \t]*=[ \t]*|'
    rf'(?<![\w-])--?(?:{CREDENTIAL_NAME})(?:[ \t]*[=:][ \t]*|[ \t]+))'
    r'[\x22\x27`]?[a-z0-9._~+/%=!$*:@^-]{8,}')
BASIC_AUTH = re.compile(
    r'(?i)(?<![\w-])(?:proxy-)?authorization[\x22\x27]?[ \t]*[:=][ \t]*'
    r'[\x22\x27`]?basic[ \t]+[a-z0-9._~+/-]+={0,2}')
FACTORY_ASSIGNMENT = re.compile(
    r'\b(?:ENGINEER_FACTORY_OPENAI_API_KEY|OPENAI_DECISIONS_API_KEY|OPENAI_API_KEY|CODEX_API_KEY|'
    r'JIRA_TOKEN|GH_TOKEN|GITHUB_TOKEN|EF_CONNECTION_[A-Z][A-Z0-9_]{0,63})'
    r'(?:[\x22\x27]\]?)?\s*(?::\s*|=(?![=>])[ \t]*)'
    r'(?:[\x22\x27`][^\x22\x27`\r\n]|[^\s\x22\x27`;,}\]])')
DENY = ()
REVIEWED = {}
CACHE = {}
TOTAL = 0


class Refusal(Exception):
    pass


def require(condition, code='invalid-input'):
    if not condition:
        raise Refusal(code)


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'duplicate-key')
        result[key] = value
    return result


def parse(data):
    return json.loads(data.decode('utf-8'), object_pairs_hook=unique)


def regular(path, limit=MAX_PACKAGE):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= limit, 'unsafe-file')
    return info.st_size


def digest(stream, limit=MAX_PACKAGE):
    h = sha256()
    size = 0
    for block in iter(lambda: stream.read(MIB), b''):
        size += len(block)
        require(size <= limit, 'size-limit')
        h.update(block)
    return h.hexdigest()


def file_hash(path):
    regular(path)
    with path.open('rb') as stream:
        return digest(stream)


def run(args, limit=MAX_BLOB, timeout=90):
    # Spool bounded command output without disclosing stderr or command arguments.
    env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
    env.update(GIT_NO_REPLACE_OBJECTS='1', GIT_NO_LAZY_FETCH='1',
               GIT_TERMINAL_PROMPT='0', GIT_OPTIONAL_LOCKS='0', LC_ALL='C')
    with tempfile.TemporaryFile() as out:
        result = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=out,
                                stderr=subprocess.DEVNULL, env=env, timeout=timeout)
        require(result.returncode == 0, 'tool-failed')
        require(out.tell() <= limit, 'size-limit')
        out.seek(0)
        return out.read()


def git(*args, limit=MAX_BLOB):
    return run(['git', '--no-replace-objects', '-c', 'core.fsmonitor=false',
                '-c', 'protocol.allow=never', *args], limit)


def revision(value, *, peel=True):
    require(re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_./~^+-]{0,255}', value), 'invalid-ref')
    target = value + '^{commit}' if peel else value
    oid = git('rev-parse', '--verify', '--end-of-options', target).decode().strip()
    require(OID.fullmatch(oid), 'invalid-ref')
    return oid


def public_address(address):
    address = address.lower()
    local, _, domain = address.partition('@')
    require(address in ('git@github.com', 'noreply@github.com') or
            (local and not re.search(r'[\s<>]', local) and
             domain in ('users.noreply.github.com', 'example.invalid',
                        'example.com', 'example.org', 'example.test')),
            'private-identifier')


def contributor_address(address):
    """Accept ordinary commit attribution, but no machine-local or reserved host."""
    domain = address.rpartition('@')[2].lower()
    if not EMAIL.fullmatch(address) or LOCAL_DOMAIN.search(domain):
        public_address(address)


def inspect_text(text, name='', fixture_spans=()):
    require('\0' not in text, 'binary-content')
    folded = text.casefold()
    require(not any(term in folded for term in DENY), 'local-deny-term')
    # Character offsets in a sealed UTF-8 fixture, before any other substitutions.
    # Keep the raw deny check above and scan the rest under today's rules.
    end = len(text)
    for start, stop in reversed(fixture_spans):
        require(0 <= start < stop <= end, 'history-policy')
        text = text[:start] + 'fixture' + text[stop:]
        end = start
    if name == 'tests/openai-compatible-provider.test.mjs':
        key = 'process.env.ENGINEER_FACTORY_OPENAI_API_KEY'
        text = re.sub(rf"(?m)^  {re.escape(key)} = (?:'synthetic-key'|secret)$", '', text)
    elif name == 'tests/local-integrations.test.mjs':
        gh, github = 'GH_TOKEN', 'GITHUB_TOKEN'
        key, codex, jira = 'OPENAI_DECISIONS_API_KEY', 'CODEX_API_KEY', 'JIRA_TOKEN'
        text = text.replace(f",PATH:process.env.PATH,{jira}:'jira-secret',{gh}:'gh-secret',SSH_AUTH_SOCK:",
                            ',PATH:process.env.PATH,SSH_AUTH_SOCK:')
        text = text.replace(f",{key}:'decision-secret',{codex}:'separate-key'}}", '}')
        text = text.replace(f",{gh}:'private',{github}:'private',", ',')
    elif name == 'tests/decisions.test.mjs':
        key = 'OPENAI_DECISIONS_API_KEY'
        text = text.replace(f'makeSut(t, undefined, {{ {key}: key }})', 'makeSut()')
    elif name == 'packaging/ubuntu/roles-smoke.sh':
        key = 'GH_TOKEN'
        text = text.replace(f'executorEnvironment({{{key}:1,SSH_AUTH_SOCK:1,GIT_ASKPASS:1}}', 'executorEnvironment({}')
    # Check assignments before the broader test-literal substitutions below.
    require(not FACTORY_ASSIGNMENT.search(text) and not BASIC_AUTH.search(text), 'credential')
    # Match only the published identifiers and fixture contexts, never their values in general.
    if name == 'src/workspace-dependencies.mjs':
        text = re.sub(r'\bnpm_config_(?:userconfig|globalconfig|ignore_scripts)(?=:)', 'config', text)
    if name in ('tests/independent-checks.test.mjs', 'tests/workspace-dependencies.test.mjs'):
        text = re.sub(r'\benv\.npm_config_(?:userconfig|globalconfig)(?=[,)])', 'env.config', text)
    if name == 'tests/factory-read-mcp.test.mjs':
        fixture = '.codex/skills/repo-worktree/secret-example.md'
        text = text.replace(f"const secret = '{fixture}'", "const secret = 'fixture'")
    if name == 'tests/parity.test.mjs':
        fixture = 'https://operator:' + 'fixture-secret' + '@ci.example/run/42'
        text = text.replace(f"reference:'{fixture}'", "reference:'fixture'")
    if name == 'docs/assets/sample-pr-review-report.html':
        sample = '3b31af05-e68b-44e0-' + 'bedf-e3be465b11b8'
        text = text.replace(f'data-id="{sample}"', 'data-id="sample"')
        link = 'href="http://127.0.0.1:4328/?activity='
        text = text.replace(f'{link}{sample}&amp;finding=', f'{link}sample&amp;finding=')
    # Narrow exceptions for already published guest accounts and test literals.
    if name.startswith(('packaging/ubuntu/', 'scripts/assistant-gui-smoke.mjs')):
        text = re.sub(r'/home/(?:ubuntu|publisher|executor)(?![\w.-])', '/guest', text)
    if name.startswith('tests/'):
        text = re.sub(r'/home/(?:operator|peer|ubuntu|publisher|executor)(?![\w.-])', '/guest', text)
        text = re.sub(r'https?://user:(?:password|pass|secret|fixture-secret)@(?=(?:example\.(?:com|invalid)|tasks\.example\.com|remote\.example|github\.com|mcp\.atlassian\.com)(?:/|\b))', 'https://', text)
        text = re.sub(r'\bsk-(?:fixture-never-a-real-api-key|another-fixture-key-only|local-ollama-secret-999999999|fixture-secret-value-1234567890|test-private-only)(?![\w-])', 'fixture', text)
        text = re.sub(r'\b(?:synthetic-[a-z-]+|private-fixture-token|fixture-secret|refresh-secret|temporary-test-only|private-value|fixture-token)(?![\w-])', 'fixture', text)
        if name == 'tests/parity.test.mjs':
            # The URL redaction fixtures also use multi-word synthetic values.
            text = re.sub(r'''(["'])fixture(?:,? fixture| "fixture", fixture)\1''', r'\1fixture\1', text)
    require(not SECRET.search(text) and not CREDENTIAL_FIELD.search(text) and
            not CREDENTIAL_ARGUMENT.search(text), 'credential')
    require(not PRIVATE.search(text), 'private-reference')
    for match in EMAIL.finditer(text):
        public_address(match.group())
    for domain in re.findall(r'https?://([\w-]+)\.atlassian\.net\b', text, re.I):
        require(domain.lower() in ('example', 'fixture', 'unknown', 'another', 'team'), 'private-url')


def safe_name(name, source=True):
    require(name and len(name.encode()) <= 1024 and '\\' not in name and ':' not in name and
            all(part not in ('', '.', '..') for part in name.split('/')) and
            not re.search(r'[\x00-\x1f\x7f]', name), 'unsafe-name')
    inspect_text(name)
    if source:
        require(not REJECT.search(name), 'sensitive-file')


def inspect_gif(data):
    stream = BytesIO(data)

    def read(size):
        block = stream.read(size)
        require(len(block) == size, 'invalid-media')
        return block

    def color_table(flags):
        if flags & 0x80:
            read(6 << (flags & 7))

    def subblocks(as_text=False):
        content = bytearray()
        for count in range(1000000):
            size = read(1)[0]
            if not size:
                if as_text:
                    inspect_text(content.decode('utf-8'))
                return count
            block = read(size)
            if as_text:
                require(len(content) + size <= MIB, 'size-limit')
                content.extend(block)
        raise Refusal('size-limit')

    require(read(6) in (b'GIF87a', b'GIF89a'), 'invalid-media')
    screen = read(7)
    require(any(screen[:2]) and any(screen[2:4]), 'invalid-media')
    color_table(screen[4])
    images = 0
    for _ in range(100000):
        kind = read(1)[0]
        if kind == 0x3b:
            require(images and stream.tell() == len(data), 'invalid-media')
            return
        if kind == 0x2c:
            frame = read(9)
            require(any(frame[4:6]) and any(frame[6:8]), 'invalid-media')
            color_table(frame[8])
            require(2 <= read(1)[0] <= 8 and subblocks(), 'invalid-media')
            images += 1
            continue
        require(kind == 0x21, 'invalid-media')
        label = read(1)[0]
        if label != 0xfe:
            size = {0x01: 12, 0xf9: 4, 0xff: 11}.get(label)
            require(size is not None and read(1)[0] == size, 'invalid-media')
            read(size)
        if label == 0xf9:
            require(read(1) == b'\0', 'invalid-media')
        else:
            # Comments and plain text can span multiple length-prefixed blocks.
            subblocks(as_text=label in (0xfe, 0x01))
    raise Refusal('size-limit')


def inspect_mp4(data):
    # Follow metadata containers only. Short deny terms must never be matched
    # against arbitrary compressed samples or structural box identifiers.
    children = {
        b'': (b'moov', b'meta', b'udta'),
        b'moov': (b'trak', b'udta', b'meta'),
        b'trak': (b'mdia', b'udta', b'meta'),
        b'mdia': (b'udta', b'meta'),
        b'udta': (b'meta',),
        b'meta': (b'ilst',),
    }
    top = set()
    count = 0

    def boxes(raw):
        nonlocal count
        while raw:
            count += 1
            require(count <= 100000, 'size-limit')
            require(len(raw) >= 8, 'invalid-media')
            size = int.from_bytes(raw[:4], 'big')
            kind = bytes(raw[4:8])
            header = 8
            if size == 1:
                require(len(raw) >= 16, 'invalid-media')
                size = int.from_bytes(raw[8:16], 'big')
                header = 16
            require(header <= size <= len(raw), 'invalid-media')
            yield kind, raw[header:size]
            raw = raw[size:]

    def text(raw, encoding='utf-8'):
        require(len(raw) <= MIB, 'size-limit')
        try:
            value = bytes(raw).decode(encoding)
        except UnicodeError:
            raise Refusal('unsupported-media-metadata') from None
        inspect_text(value.removesuffix('\0'))

    def visit(parent, raw):
        for kind, body in boxes(raw):
            if not parent:
                top.add(kind)
            if parent == b'ilst':
                require(body, 'invalid-media')
                for field, value in boxes(body):
                    require(field == b'data' and len(value) >= 8, 'unsupported-media-metadata')
                    format_id = int.from_bytes(value[:4], 'big')
                    require(format_id in (1, 2), 'unsupported-media-metadata')
                    encoding = 'utf-8' if format_id == 1 else 'utf-16-be'
                    if format_id == 2 and bytes(value[8:10]) in (b'\xfe\xff', b'\xff\xfe'):
                        encoding = 'utf-16'
                    text(value[8:], encoding)
            elif kind in children.get(parent, ()):
                if kind == b'meta':
                    require(len(body) >= 4 and bytes(body[:4]) == bytes(4), 'unsupported-media-metadata')
                    body = body[4:]
                visit(kind, body)
            elif kind == b'hdlr' and parent in (b'meta', b'mdia'):
                require(len(body) >= 24, 'invalid-media')
                text(body[24:])
            elif parent == b'udta' and kind.startswith(b'\xa9'):
                # QuickTime user data has a two-byte length and language code.
                require(len(body) >= 4 and int.from_bytes(body[:2], 'big') == len(body) - 4,
                        'unsupported-media-metadata')
                text(body[4:])
            elif parent in (b'udta', b'meta') or kind in (b'uuid', b'XMP_', b'xml ', b'bxml', b'ilst'):
                raise Refusal('unsupported-media-metadata')

    visit(b'', memoryview(data))
    require({b'moov', b'mdat'} <= top, 'invalid-media')


def media(name, data, historical_svg=None):
    ext = PurePosixPath(name).suffix.lower()
    digest = sha256(data).hexdigest()
    require(REVIEWED.get(name) == digest or (ext == '.svg' and historical_svg == digest),
            'unreviewed-media')
    if ext == '.svg':
        inspect_text(data.decode('utf-8'), name)
        require(b'<svg' in data and b'<!ENTITY' not in data, 'invalid-media')
        return
    if ext == '.png':
        require(data.startswith(b'\x89PNG\r\n\x1a\n'), 'invalid-media')
        pos = 8
        while pos < len(data):
            size = int.from_bytes(data[pos:pos+4], 'big')
            kind = data[pos+4:pos+8]
            end = pos + 12 + size
            require(end <= len(data) and zlib.crc32(data[pos+4:end-4]) == int.from_bytes(data[end-4:end], 'big'), 'invalid-media')
            if kind in (b'zTXt', b'iTXt', b'eXIf'):
                raise Refusal('unsupported-media-metadata')
            if kind == b'tEXt':
                inspect_text(data[pos+8:end-4].replace(b'\0', b' ').decode('latin1'))
            pos = end
            if kind == b'IEND':
                break
        require(pos == len(data) and kind == b'IEND', 'invalid-media')
    elif ext == '.webp':
        require(data[:4] == b'RIFF' and data[8:12] == b'WEBP' and
                int.from_bytes(data[4:8], 'little') + 8 == len(data), 'invalid-media')
        pos = 12
        while pos < len(data):
            kind = data[pos:pos+4]
            size = int.from_bytes(data[pos+4:pos+8], 'little')
            require(kind not in (b'EXIF', b'XMP '), 'unsupported-media-metadata')
            pos += 8 + size + size % 2
        require(pos == len(data), 'invalid-media')
    elif ext == '.gif':
        inspect_gif(data)
    else:
        require(data[4:8] == b'ftyp', 'invalid-media')
        require(not any(tag in data for tag in (b'\xa9xyz', b'com.apple.quicktime.location', b'GPSLatitude', b'GPSLongitude')), 'location-metadata')
    # Exact visual identity is mandatory even when metadata looks innocuous.
    for raw in re.findall(rb'[\x20-\x7e]{6,}', data):
        inspect_text(raw.decode('ascii'))
    for raw in re.findall(rb'(?:[\x20-\x7e]\x00){6,}', data):
        inspect_text(raw.decode('utf-16le'))
    if ext == '.mp4':
        inspect_mp4(data)


def blob(oid):
    require(OID.fullmatch(oid), 'invalid-object')
    size = int(git('cat-file', '-s', oid))
    require(0 <= size <= MAX_BLOB, 'size-limit')
    data = git('cat-file', 'blob', oid)
    require(len(data) == size, 'missing-object')
    return data


def check_blob(name, oid, commit=None):
    global TOTAL
    # Only diff sides of the original changes qualify. A new commit, tag
    # message, final tree or package must never inherit a cached exception.
    entry = HISTORY.get('blobs', {}).get(name, {}).get(oid)
    review = entry if entry and commit in entry['changes'] else {}
    key = (name, oid, bool(review))
    if key not in CACHE:
        safe_name(name)
        data = blob(oid)
        if review:
            require(sha256(data).hexdigest() == review['sha256'], 'history-policy')
        TOTAL += len(data)
        require(TOTAL <= 2 * MAX_PACKAGE and len(CACHE) < 100000, 'history-limit')
        if PurePosixPath(name).suffix.lower() in MEDIA:
            media(name, data, review.get('sha256'))
        else:
            require(not data.startswith((b'PK\x03\x04', b'\x1f\x8b', b'!<arch>\n', b'MZ\x90', b'\x7fELF')), 'unsupported-format')
            inspect_text(data.decode('utf-8'), name, review.get('fixtureSpans', ()))
        CACHE[key] = sha256(data).hexdigest()
    return CACHE[key]


def tree(head, checkout=False):
    entries = git('ls-tree', '-rz', '--full-tree', head).split(b'\0')
    require(entries.pop() == b'' and 0 < len(entries) <= 50000, 'invalid-tree')
    result = {}
    for entry in entries:
        header, raw = entry.split(b'\t', 1)
        mode, kind, oid = header.decode().split()
        name = raw.decode('utf-8')
        require(mode in ('100644', '100755') and kind == 'blob' and name not in result, 'unsupported-entry')
        result[name] = check_blob(name, oid)
        if checkout:
            path = ROOT / name
            require(path.resolve() == path and stat.S_ISREG(path.lstat().st_mode), 'checkout-entry')
            with path.open('rb') as stream:
                require(digest(stream, MAX_BLOB) == result[name], 'checkout-drift')
    return result


def inspect_git_metadata(text, commit=None):
    # Local deny terms still apply to complete identities.
    folded = text.casefold()
    require(not any(term in folded for term in DENY), 'local-deny-term')
    headers, separator, message = text.partition('\n\n')
    # Only the final automation trailer of eight individually pinned commits.
    # No general co-author exemption, including on tags or amended commits.
    expected = HISTORY.get('commits', {}).get(commit)
    if expected:
        require(sha256(text.encode()).hexdigest() == expected, 'history-policy')
        body, newline, trailer = message.rstrip('\n').rpartition('\n')
        require(newline and sha256(trailer.encode()).hexdigest() == HISTORY['automationTrailer'],
                'history-policy')
        message = body + newline + trailer.rpartition('<')[0]
    # Git permits machine-local addresses that ordinary prose matching misses.
    # Restrict structured identity validation to the object headers. Contributors
    # keep their own address in commits. Release taggers use a public address.
    lines = []
    for line in headers.split('\n'):
        if line.startswith(('author ', 'committer ', 'tagger ')):
            identity = re.fullmatch(r'([^<>]*)<([^<>]+)>([^<>]*)', line)
            require(identity, 'private-identifier')
            (public_address if line.startswith('tagger ') else contributor_address)(identity.group(2))
            line = identity.group(1) + identity.group(3)
        lines.append(line)
    inspect_text('\n'.join(lines) + separator + message)


def outgoing_commit(ref, expected_name=None):
    inspect_text(ref)
    if ref == 'HEAD':
        # Git prints an empty name for a detached HEAD. Other failures refuse.
        branch = git('branch', '--show-current').decode('utf-8').removesuffix('\n')
        if branch:
            inspect_text('refs/heads/' + branch)
    oid = revision(ref, peel=False)
    depth = 0
    while True:
        kind = git('cat-file', '-t', oid).strip()
        if kind == b'commit':
            return oid
        require(kind == b'tag', 'invalid-tag')
        require(depth < 16, 'tag-depth')
        tag = git('cat-file', 'tag', oid, limit=4*MIB).decode('utf-8')
        inspect_git_metadata(tag)
        headers, separator, _ = tag.partition('\n\n')
        lines = headers.split('\n')
        require(separator and len(lines) == 4 and lines[0].startswith('object ') and
                lines[1] in ('type tag', 'type commit') and lines[2].startswith('tag ') and
                re.fullmatch(r'tagger [^<>\r\n]+ <[^<>\r\n]+> [0-9]+ [+-][0-9]{4}', lines[3]), 'invalid-tag')
        target = lines[0][7:]
        name = lines[2][4:]
        require(OID.fullmatch(target) and len(target) == len(oid) and name, 'invalid-tag')
        git('check-ref-format', 'refs/tags/' + name)
        require(depth or expected_name is None or name == expected_name, 'event-tag')
        require(git('cat-file', '-t', target).decode().strip() == lines[1][5:], 'invalid-tag')
        oid = target
        depth += 1


def history(base, head, expected_head=None, expected_name=None):
    require(git('rev-parse', '--is-shallow-repository').strip() == b'false', 'shallow-history')
    require(not Path(git('rev-parse', '--git-path', 'info/grafts').decode().strip()).exists(), 'grafted-history')
    end = outgoing_commit(head, expected_name)
    require(expected_head is None or end == expected_head, 'event-tag')
    args = ['rev-list', '--max-count=10001', end]
    if base != '-':
        args.append('^' + revision(base))
    commits = git(*args).decode().splitlines()
    require(len(commits) <= 10000, 'history-limit')
    for commit in commits:
        require(OID.fullmatch(commit), 'invalid-object')
        inspect_git_metadata(git('cat-file', 'commit', commit, limit=4*MIB).decode('utf-8'), commit)
        rows = git('diff-tree', '--root', '-m', '-r', '--raw', '-z', '--no-commit-id',
                   '--no-renames', '--no-abbrev', commit).split(b'\0')
        require(rows.pop() == b'' and len(rows) % 2 == 0, 'invalid-diff')
        for i in range(0, len(rows), 2):
            oldmode, newmode, old, new, status = rows[i].decode().removeprefix(':').split()
            name = rows[i+1].decode('utf-8')
            safe_name(name)
            require(status in ('A', 'D', 'M', 'T'), 'invalid-diff')
            for mode, oid in ((oldmode, old), (newmode, new)):
                if mode != '000000':
                    require(mode in ('100644', '100755'), 'unsupported-entry')
                    check_blob(name, oid, commit)
    return tree(end)


def event():
    path = Path(os.environ['GITHUB_EVENT_PATH'])
    regular(path, 8*MIB)
    payload = parse(path.read_bytes())
    head = os.environ['GITHUB_SHA']
    require(OID.fullmatch(head) and revision('HEAD') == head, 'event-head')
    kind = os.environ['GITHUB_EVENT_NAME']
    if kind == 'push':
        before = payload['before']
        after = payload['after']
        require(OID.fullmatch(before) and OID.fullmatch(after) and len(before) == len(after) == len(head) and
                after.strip('0') and not payload.get('deleted'), 'event-range')
        ref = payload['ref']
        inspect_text(ref)
        require(os.environ.get('GITHUB_REF', ref) == ref, 'event-ref')
        git('check-ref-format', ref)
        if ref.startswith('refs/tags/'):
            require(re.fullmatch(r'refs/tags/[\w./+-]+', ref), 'event-tag')
            preserved = os.environ.get('FACTORY_EVENT_TAG')
            require(not preserved or preserved == 'refs/factory/event-tag', 'event-tag')
            original = revision(preserved or ref, peel=False)
            local = revision(ref, peel=False)
            require(local in (original, head), 'event-tag')
            require(after == original or (not preserved and after == head and local == original), 'event-tag')
            # A tag replacement must not hide history behind a previous tag target.
            history('-', original, expected_head=head, expected_name=ref[10:])
            if preserved:
                with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as output:
                    output.write('tag_object=' + original + '\n')
        else:
            require(ref.startswith('refs/heads/') and after == head, 'event-range')
            history('-' if not before.strip('0') else before, head, expected_head=head)
    elif kind == 'pull_request':
        pr = payload['pull_request']
        base, tip = pr['base']['sha'], pr['head']['sha']
        require(OID.fullmatch(base) and OID.fullmatch(tip), 'event-range')
        inspect_text(pr['head']['ref'])
        parents = git('rev-list', '--parents', '-n', '1', head).decode().split()
        require(parents == [head, base, tip] or head == tip, 'event-parents')
        history(base, head)
    else:
        raise Refusal('unsupported-event')


def source_tar(rev, filename, prefix=''):
    oid = revision(rev)
    sources = tree(oid)
    if prefix:
        require(prefix.endswith('/'), 'archive-prefix')
        safe_name(prefix[:-1])
    path = Path(filename)
    regular(path, MAX_TREE)
    data = path.read_bytes()
    if data.startswith(b'\x1f\x8b'):
        require(len(data) >= 18 and data[2:4] == b'\x08\x00', 'gzip-metadata')
        decoder = zlib.decompressobj(31)
        data = decoder.decompress(data, MAX_TREE + 1)
        require(decoder.eof and not decoder.unused_data and not decoder.unconsumed_tail, 'invalid-gzip')
    require(len(data) <= MAX_TREE, 'size-limit')
    # Equality covers headers, names, PAX data, padding, duplicates and trailing bytes.
    expected = git('archive', '--format=tar', '--prefix=' + prefix, oid, limit=MAX_TREE)
    require(expected == data, 'archive-mismatch')
    del expected
    # Git can apply export-subst even when two archives are byte-identical.
    with tarfile.open(fileobj=BytesIO(data), mode='r:') as bundle:
        seen = set()
        for item in bundle:
            require(item.name not in seen and len(seen) < 100000 and not item.issparse(), 'archive-entry')
            seen.add(item.name)
            if prefix and item.isdir() and item.name == prefix[:-1]:
                continue
            require(item.name.startswith(prefix), 'archive-prefix')
            name = item.name[len(prefix):]
            safe_name(name, not item.isdir())
            if item.isdir():
                continue
            require(item.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and name in sources and
                    0 <= item.size <= MAX_BLOB, 'archive-entry')
            with bundle.extractfile(item) as stream:
                require(digest(stream, MAX_BLOB) == sources[name], 'archive-content')


SOURCE_ROOTS = ('.claude/skills/install-factory/SKILL.md AGENTS.md .gitignore .codex/skills '
                'README.md CHANGELOG.md docs tests scripts pnpm-lock.yaml pnpm-workspace.yaml '
                'src factory public skills package.json package-lock.json LICENSE packaging/ubuntu '
                'packaging/macos/transfer.sh plugins/engineer-factory').split()
APP = 'opt/engineer-factory/'
EXTRA = {
    APP + 'bin/launch': 'packaging/ubuntu/launch',
    APP + 'libexec/isolation-profile': 'packaging/ubuntu/isolation-profile',
    APP + 'libexec/enable-isolation': 'packaging/ubuntu/enable-isolation',
    'usr/share/applications/engineer-factory.desktop': 'packaging/ubuntu/engineer-factory.desktop',
    'usr/share/icons/hicolor/scalable/apps/engineer-factory.svg': 'packaging/ubuntu/engineer-factory.svg',
    'usr/share/metainfo/io.github.ayrtonmsa.EngineerFactory.metainfo.xml': 'packaging/ubuntu/io.github.ayrtonmsa.EngineerFactory.metainfo.xml',
    'usr/share/doc/engineer-factory/copyright': 'LICENSE',
    'usr/lib/systemd/user/engineer-factory-desktop.service': 'packaging/ubuntu/engineer-factory-desktop.service',
}
VENDOR = (APP + 'node_modules/', APP + 'lib/node_modules/npm/')


def package_tar(package, option):
    # Never extract paths or execute maintainer scripts. Bound decompressed output.
    with tempfile.TemporaryFile() as archive:
        with subprocess.Popen(['dpkg-deb', option, str(package)], stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL) as proc:
            try:
                for block in iter(lambda: proc.stdout.read(MIB), b''):
                    require(archive.tell() + len(block) <= 2 * MAX_PACKAGE, 'package-limit')
                    archive.write(block)
                require(proc.wait(timeout=60) == 0, 'invalid-deb')
            finally:
                proc.stdout.close()
        archive.seek(0)
        with tarfile.open(fileobj=archive, mode='r:') as bundle:
            seen = set()
            for item in bundle:
                name = item.name.removeprefix('./')
                if name in ('', '.') and item.isdir():
                    continue
                safe_name(name, False)
                require(name not in seen and len(seen) < 100000 and not item.issparse(), 'package-entry')
                seen.add(name)
                inspect_text(item.uname + ' ' + item.gname)
                for key, value in item.pax_headers.items():
                    inspect_text(key + '=' + value)
                if item.isdir():
                    continue
                require(item.isfile() or item.issym(), 'package-entry')
                if item.issym():
                    inspect_text(item.linkname)
                    require(not item.linkname.startswith('/') and '\\' not in item.linkname, 'package-link')
                    target = os.path.normpath(os.path.join(os.path.dirname(name), item.linkname))
                    require((name == APP + 'bin/npm' and target == APP + 'lib/node_modules/npm/bin/npm-cli.js') or
                            any(name.startswith(root) and target.startswith(root) for root in VENDOR), 'package-link')
                    yield name, None
                else:
                    require(0 <= item.size <= MAX_PACKAGE, 'package-limit')
                    with bundle.extractfile(item) as stream:
                        yield name, stream


def inspect_deb(package, head, arch, version, sources):
    for field, expected in [('Package', 'engineer-factory'), ('Architecture', arch),
                            ('Version', version.replace('-', '~', 1))]:
        require(run(['dpkg-deb', '-f', str(package), field]).decode().strip() == expected, 'guest-identity')
    control = set()
    for name, stream in package_tar(package, '--ctrl-tarfile'):
        require(name in ('control', 'triggers', 'postinst', 'prerm') and stream is not None, 'control-entry')
        data = stream.read(MIB + 1)
        require(len(data) <= MIB, 'control-limit')
        inspect_text(data.decode(), 'packaging/ubuntu/' + name)
        if name in ('postinst', 'prerm'):
            require(sha256(data).hexdigest() == sources['packaging/ubuntu/' + name], 'control-drift')
        if name == 'triggers':
            require(data == b'interest-noawait /usr/bin/bwrap\n', 'control-drift')
        control.add(name)
    require(control == {'control', 'triggers', 'postinst', 'prerm'}, 'missing-control')
    selected = {n: h for n, h in sources.items() if any(n == r or n.startswith(r + '/') for r in SOURCE_ROOTS)}
    expected = {APP + n: h for n, h in selected.items()}
    expected.update({n: sources[src] for n, src in EXTRA.items()})
    found = set()
    runtime = set()
    for name, stream in package_tar(package, '--fsys-tarfile'):
        if name.startswith(VENDOR):
            if stream is not None:
                runtime.add('npm' if name.startswith(VENDOR[1]) else 'dependencies')
            continue
        if name == APP + 'bin/npm':
            require(stream is None, 'runtime-link')
            runtime.add('npm-link')
        elif name in (APP + 'bin/node', APP + 'NODE-LICENSE'):
            require(stream is not None and stream.read(1), 'missing-runtime')
            runtime.add(name)
        elif name in (APP + 'self-source.json', APP + 'build-info.json'):
            require(stream is not None, 'package-entry')
            data = stream.read(8*MIB + 1)
            require(len(data) <= 8*MIB, 'manifest-limit')
            inspect_text(data.decode())
            value = parse(data)
            if name.endswith('self-source.json'):
                require(value == selected, 'source-manifest')
            else:
                require(isinstance(value, dict) and set(value) == {'base', 'localChanges', 'localCandidate', 'reusedDependencies'} and
                        value['base'] == head and all(value[k] is False for k in ('localChanges', 'localCandidate', 'reusedDependencies')), 'build-info')
            found.add(name)
        else:
            require(name in expected and stream is not None and digest(stream, MAX_BLOB) == expected[name], 'package-source')
            found.add(name)
    require(found == set(expected) | {APP + 'self-source.json', APP + 'build-info.json'}, 'missing-source')
    require(runtime == {'npm', 'dependencies', 'npm-link', APP + 'bin/node', APP + 'NODE-LICENSE'}, 'missing-runtime')


def inspect_zip(path, guest, sources):
    prefix = 'Engineer Factory.app/Contents/'
    copies = {'Resources/install-guest.sh': 'scripts/install-guest.sh',
              'Resources/factory/host-bridge.mjs': 'factory/host-bridge.mjs',
              'Resources/scripts/connect-host.mjs': 'scripts/connect-host.mjs', 'Resources/LICENSE': 'LICENSE'}
    names = set(copies) | {'MacOS/Factory', 'Info.plist', 'Resources/Factory.icns',
                           'Resources/factory.deb', 'Resources/transfer.sh'}
    with zipfile.ZipFile(path) as bundle:
        entries = bundle.infolist()
        require(not bundle.comment and len(entries) == len(names) and
                {i.filename for i in entries} == {prefix + n for n in names}, 'zip-inventory')
        for item in entries:
            safe_name(item.filename, False)
            require(item.orig_filename == item.filename and not item.comment and not item.extra and
                    item.compress_type == zipfile.ZIP_STORED and not item.flag_bits & 1 and
                    stat.S_ISREG(item.external_attr >> 16) and 0 < item.file_size <= MAX_PACKAGE, 'zip-entry')
            name = item.filename[len(prefix):]
            with bundle.open(item) as stream:
                if name == 'Resources/factory.deb':
                    require(digest(stream) == guest, 'zip-guest')
                elif name in copies:
                    require(digest(stream, MAX_BLOB) == sources[copies[name]], 'zip-source')
                else:
                    data = stream.read(MAX_BLOB + 1)
                    require(len(data) <= MAX_BLOB, 'zip-limit')
                    if name == 'Resources/Factory.icns':
                        require(data[:4] == b'icns' and int.from_bytes(data[4:8], 'big') == len(data), 'zip-icon')
                    else:
                        inspect_text(data.decode())
                        if name == 'MacOS/Factory':
                            require(guest in data.decode(), 'zip-launcher')


def receipt(path, value=None):
    if value is not None:
        with path.open('x', encoding='utf-8') as out:
            json.dump(value, out, sort_keys=True)
        return value
    regular(path, 2048)
    return parse(path.read_bytes())


def release_evidence(temp, arch, version, head, deb, guest, artifact, output):
    original = os.environ.get('FACTORY_TAG_OBJECT', '')
    ref = os.environ.get('GITHUB_REF', '')
    if not original and not ref.startswith('refs/tags/'):
        return
    require(os.environ.get('GITHUB_EVENT_NAME') == 'push' and OID.fullmatch(original) and
            len(original) == len(head) and ref.startswith('refs/tags/'), 'release-identity')
    repository = os.environ['GITHUB_REPOSITORY']
    require(re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository), 'release-identity')
    inspect_text(ref)
    inspect_text(repository)
    run_id, attempt = os.environ['GITHUB_RUN_ID'], os.environ['GITHUB_RUN_ATTEMPT']
    require(all(re.fullmatch(r'[1-9][0-9]{0,18}', value) for value in (run_id, attempt)), 'release-run')
    tree_id = git('rev-parse', '--verify', 'HEAD^{tree}').decode().strip()
    require(OID.fullmatch(tree_id), 'release-tree')
    deb_size, host_size = regular(deb), regular(artifact)
    record = [1, repository, '.github/workflows/validate.yml', run_id, attempt, ref, original,
              head, tree_id, version, arch, [deb.name, deb_size, guest],
              [artifact.name, host_size, output]]
    canonical = json.dumps(record, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    fingerprint = sha256(canonical).hexdigest()
    path = temp / f'factory-release-{arch}.json'
    with path.open('xb') as stream:
        stream.write(canonical)
    # Public artifact metadata carries the independently computed identities.
    name = f'proof-{attempt}-{arch}-{deb_size}-{guest}-{host_size}-{output}-{fingerprint}'
    require(len(name) <= 255, 'release-evidence')
    with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as result:
        result.write('proof=' + name + '\n')


def distribution(action, arch):
    require(arch in ('amd64', 'arm64'), 'architecture')
    head = revision('HEAD')
    require(os.environ['GITHUB_SHA'] == head, 'checkout-revision')
    temp = Path(os.environ['RUNNER_TEMP'])
    require(temp.is_absolute() and temp.resolve() == temp and temp.is_dir() and
            temp != ROOT and ROOT not in temp.parents, 'receipt-directory')
    dist = ROOT / 'dist'
    host = dist / 'host'
    require(not dist.is_symlink() and not host.is_symlink(), 'distribution-directory')
    version = parse(git('show', head + ':package.json'))['version']
    number = r'(?:0|[1-9][0-9]*)'
    require(isinstance(version, str) and re.fullmatch(
        rf'{number}\.{number}\.{number}(?:-alpha\.{number})?', version), 'package-version')
    deb = dist / f'engineer-factory_{version}_{arch}.deb'
    artifact = host / ('Factory.exe' if arch == 'amd64' else 'Factory.zip')
    base = {'head': head, 'arch': arch, 'version': version}
    guest_record = temp / f'factory-privacy-{arch}-guest.json'
    host_record = temp / f'factory-privacy-{arch}-host.json'
    if action == 'clean':
        require(not git('status', '--porcelain=v1', '-z', '--untracked-files=all') and
                not dist.exists() and not guest_record.exists() and not host_record.exists(), 'unclean-build')
        sources = tree(head, True)
        for path in ('scripts/privacy/check.py', POLICY, HISTORY_POLICY, 'packaging/ubuntu/build.sh',
                     'packaging/windows/build.sh', 'packaging/macos/build.py'):
            require(path in sources, 'missing-producer')
        return
    guest = file_hash(deb)
    guest_info = {**base, 'guest': guest}
    if action == 'record-deb':
        receipt(guest_record, guest_info)
        return
    require(receipt(guest_record) == guest_info, 'guest-receipt')
    if action == 'guest':
        print(guest)
        return
    output = file_hash(artifact)
    host_info = {**guest_info, 'name': artifact.name, 'output': output}
    if action == 'record-host':
        receipt(host_record, host_info)
        return
    require(action == 'verify' and receipt(host_record) == host_info, 'host-receipt')
    expected_files = {artifact.name, 'SHA256SUMS'}
    expected_checksum = f'{output}  {artifact.name}\n'.encode()
    require({p.name for p in host.iterdir()} == expected_files, 'upload-inventory')
    sums = host / 'SHA256SUMS'
    regular(sums, 256)
    require(sums.read_bytes() == expected_checksum, 'upload-checksum')
    require(not git('status', '--porcelain=v1', '-z', '--untracked-files=all'), 'checkout-drift')
    sources = tree(head, True)
    inspect_deb(deb, head, arch, version, sources)
    if arch == 'arm64':
        inspect_zip(artifact, guest, sources)
    else:
        # The trusted producer extracts NSIS and compares its guest and helpers.
        with artifact.open('rb') as stream:
            require(stream.read(2) == b'MZ', 'windows-format')
    require(file_hash(deb) == guest and file_hash(artifact) == output and
            sums.read_bytes() == expected_checksum and
            {p.name for p in host.iterdir()} == expected_files, 'artifact-drift')
    release_evidence(temp, arch, version, head, deb, guest, artifact, output)


def main(args):
    global DENY, REVIEWED, HISTORY, TOTAL
    DENY, TOTAL = (), 0
    CACHE.clear()
    require(git('rev-parse', '--show-toplevel').decode().rstrip('\n') == str(ROOT), 'repository-root')
    if 'FACTORY_PRIVACY_DENY_FILE' in os.environ:
        path = Path(os.environ['FACTORY_PRIVACY_DENY_FILE'])
        require(path.is_absolute() and path.resolve() == path and ROOT not in path.parents, 'deny-file')
        regular(path, 65536)
        DENY = tuple(line.strip().casefold() for line in path.read_text(encoding='utf-8').splitlines() if line.strip())
        require(0 < len(DENY) <= 512 and all(2 <= len(t) <= 256 for t in DENY), 'deny-file')
    historical = ROOT / HISTORY_POLICY
    require(historical.resolve() == historical, 'history-policy')
    regular(historical, MIB)
    data = historical.read_bytes()
    require(data == git('show', 'HEAD:' + HISTORY_POLICY) and
            sha256(data).hexdigest() == HISTORY_SHA256, 'history-policy')
    HISTORY = parse(data)
    policy = ROOT / POLICY
    require(policy.resolve() == policy, 'media-policy')
    regular(policy, MIB)
    data = policy.read_bytes()
    require(data == git('show', 'HEAD:' + POLICY), 'media-policy-drift')
    REVIEWED = parse(data)
    require(isinstance(REVIEWED, dict) and len(REVIEWED) <= 1000, 'media-policy')
    for name, value in REVIEWED.items():
        safe_name(name)
        require(PurePosixPath(name).suffix.lower() in MEDIA and isinstance(value, str) and HEX.fullmatch(value), 'media-policy')
    if len(args) in (2, 3) and args[0] == 'source':
        history(args[1], args[2] if len(args) == 3 else 'HEAD')
    elif args == ['ci']:
        event()
    elif len(args) in (3, 4) and args[0] == 'tar':
        source_tar(*args[1:])
    elif len(args) == 2 and args[0] in ('clean', 'record-deb', 'guest', 'record-host', 'verify'):
        distribution(*args)
    else:
        raise Refusal('usage')
    if args[0] != 'guest':
        print('Distribution privacy check passed.')


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except Refusal as error:
        sys.exit('Distribution privacy check refused: ' + str(error))
    except Exception:
        sys.exit('Distribution privacy check refused: unavailable-or-invalid-input')
