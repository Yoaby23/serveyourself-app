const { createHash } = require('node:crypto');
const { createWriteStream } = require('node:fs');
const { mkdir, mkdtemp, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const repository = 'Yoaby23/serveyourself-app';
const versionPattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const digestPattern = /^[0-9a-f]{64}$/;
const maxInstallerBytes = 300 * 1024 * 1024;

function releaseRequest(update, installed) {
    const { version, sha256 } = update ?? {};
    if (typeof version !== 'string' || !versionPattern.test(version) || !versionPattern.test(installed) ||
        typeof sha256 !== 'string' || !digestPattern.test(sha256)) {
        throw new Error('La actualización de Windows no es válida.');
    }
    const current = installed.split('.').map(Number);
    const next = version.split('.').map(Number);
    const difference = next.findIndex((part, index) => part !== current[index]);
    if (difference < 0 || next[difference] < current[difference]) throw new Error('Ya tienes esta versión o una más reciente.');
    const tag = 'windows-v' + version;
    const name = `ServeYourself-${version}-Windows-x64.exe`;
    return {
        tag, name, sha256,
        metadata: `https://api.github.com/repos/${repository}/releases/tags/${tag}`,
        download: `https://github.com/${repository}/releases/download/${tag}/${name}`
    };
}

async function downloadInstaller(request, folder, requestFetch) {
    let url = new URL(request.download);
    const options = { redirect: 'manual', signal: AbortSignal.timeout(15 * 60 * 1000) };
    for (let attempt = 0; attempt < 5; attempt++) {
        const response = await requestFetch(url.href, options);
        if ([301, 302, 303, 307, 308].includes(response.status)) {
            const next = response.headers.get('location');
            await response.body?.cancel();
            url = new URL(next ?? '', url);
            if (url.protocol !== 'https:' || url.username || url.password || url.port ||
                !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname)) {
                throw new Error('El destino de la descarga de Windows no es válido.');
            }
            continue;
        }
        if (!response.ok || !response.body) throw new Error('No se pudo descargar la actualización de Windows.');
        const installer = join(folder, request.name);
        const hash = createHash('sha256');
        let received = 0;
        await pipeline(Readable.fromWeb(response.body), new Transform({
            transform(chunk, _encoding, callback) {
                received += chunk.length;
                if (received > maxInstallerBytes) callback(new Error('La descarga de Windows excede el tamaño permitido.'));
                else {
                    hash.update(chunk);
                    callback(null, chunk);
                }
            }
        }), createWriteStream(installer, { flags: 'wx' }), { signal: options.signal });
        if (hash.digest('hex') !== request.sha256) throw new Error('La descarga de Windows no pasó la comprobación de integridad.');
        return installer;
    }
    throw new Error('No se pudo llegar a la descarga de Windows.');
}

async function prepareWindowsUpdate(update, installed, cache, requestFetch = fetch) {
    const request = releaseRequest(update, installed);
    const response = await requestFetch(request.metadata, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('No se pudo verificar la publicación de Windows.');
    const release = await response.json();
    if (release.tag_name !== request.tag || release.draft || release.prerelease ||
        !release.assets?.some(asset => asset.name === request.name && asset.state === 'uploaded' &&
            asset.browser_download_url === request.download && asset.digest === 'sha256:' + request.sha256 &&
            asset.size > 0 && asset.size <= maxInstallerBytes)) {
        throw new Error('El instalador no coincide con la publicación de ServeYourself.');
    }
    await mkdir(cache, { recursive: true });
    const folder = await mkdtemp(join(cache, 'release-'));
    try {
        return await downloadInstaller(request, folder, requestFetch);
    } catch (error) {
        await rm(folder, { recursive: true, force: true }).catch(() => {});
        throw error;
    }
}

module.exports = { prepareWindowsUpdate };
