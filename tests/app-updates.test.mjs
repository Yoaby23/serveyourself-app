import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findNativeRelease } from '../app-updates.js';
import windows from '../desktop/update.cjs';

const downloadBase = 'https://github.com/Yoaby23/serveyourself-app/releases/download/';
const binary = Buffer.from('ServeYourself QA installer');
const sha256 = createHash('sha256').update(binary).digest('hex');

function release(platform, version) {
    const tag = platform + '-v' + version;
    const name = platform === 'android' ? `ServeYourself-Android-${version}.apk` : `ServeYourself-${version}-Windows-x64.exe`;
    return {
        tag_name: tag, draft: false, prerelease: false,
        assets: [{ name, state: 'uploaded', browser_download_url: downloadBase + tag + '/' + name,
            digest: 'sha256:' + sha256, size: binary.length }]
    };
}

test('ofrece la publicación estable más alta con el instalador exacto de la plataforma', () => {
    const pending = { ...release('android', '1.0.0'), assets: [] };
    const beta = { ...release('android', '2.0.0'), prerelease: true };
    const invalid = release('android', '3.0.0');
    invalid.assets[0].browser_download_url = 'https://example.invalid/update.apk';
    const candidate = [pending, beta, invalid, release('windows', '4.0.0'), release('android', '0.2.10'), release('android', '0.2.9')];
    assert.deepEqual(findNativeRelease(candidate, { platform: 'android', version: '0.2.8' }), { version: '0.2.10', sha256 });
    assert.equal(findNativeRelease(candidate, { platform: 'android', version: '0.2.11' }), null);
    assert.equal(findNativeRelease(candidate, { platform: 'android', version: '0.2.8-qa' }), null);
});

const next = { version: '0.3.1', sha256 };
const published = release('windows', next.version);
const asset = published.assets[0].browser_download_url;
const destination = 'https://release-assets.githubusercontent.com/fixture';
const metadata = 'https://api.github.com/repos/Yoaby23/serveyourself-app/releases/tags/windows-v0.3.1';

function fixture({ redirect = destination, bytes = binary } = {}) {
    return async url => {
        if (url === metadata) return Response.json(published);
        if (url === asset) return Response.redirect(redirect);
        assert.equal(url, destination);
        return new Response(bytes);
    };
}

test('Windows guarda un instalador verificado para iniciar la actualización', async t => {
    const folder = await mkdtemp(join(tmpdir(), 'sy-windows-test-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const file = await windows.prepareWindowsUpdate(next, '0.3.0', folder, fixture());
    assert.deepEqual(await readFile(file), binary);
});

test('Windows rechaza versiones antiguas, una descarga alterada y redirecciones externas', async t => {
    const folder = await mkdtemp(join(tmpdir(), 'sy-windows-test-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    await assert.rejects(windows.prepareWindowsUpdate(next, '0.3.2', folder, fixture()), /más reciente/);
    await assert.rejects(windows.prepareWindowsUpdate({ ...next, sha256: '0'.repeat(64) }, '0.3.0', folder, fixture()), /no coincide/);
    await assert.rejects(windows.prepareWindowsUpdate(next, '0.3.0', folder, fixture({ bytes: 'cambiado' })), /integridad/);
    await assert.rejects(windows.prepareWindowsUpdate(next, '0.3.0', folder, fixture({ redirect: 'https://example.invalid' })), /destino/);
    assert.deepEqual(await readdir(folder), []);
});
