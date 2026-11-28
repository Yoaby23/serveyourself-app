const releasesUrl = 'https://api.github.com/repos/Yoaby23/serveyourself-app/releases?per_page=30';
const downloadBase = 'https://github.com/Yoaby23/serveyourself-app/releases/download/';
const versionPattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const updateId = 'sy-app-update';
const checkInterval = 15 * 60 * 1000;
const sessionKey = 'sy-app-update-check';
let currentCheck;

function isNewer(candidate, current) {
    const next = candidate.split('.').map(Number);
    const installed = current.split('.').map(Number);
    const difference = next.findIndex((part, index) => part !== installed[index]);
    return difference >= 0 && next[difference] > installed[difference];
}

export function findNativeRelease(releases, installed) {
    const { platform, version: current } = installed;
    if (!Array.isArray(releases) || !['android', 'windows'].includes(platform) ||
        typeof current !== 'string' || !versionPattern.test(current)) return null;
    const tagPrefix = platform + '-v';
    let latest = null;
    for (const release of releases) {
        if (!release || release.draft || release.prerelease || !Array.isArray(release.assets) ||
            typeof release.tag_name !== 'string' || !release.tag_name.startsWith(tagPrefix)) continue;
        const version = release.tag_name.slice(tagPrefix.length);
        if (!versionPattern.test(version) || !isNewer(version, latest?.version || current)) continue;
        const name = platform === 'android'
            ? `ServeYourself-Android-${version}.apk`
            : `ServeYourself-${version}-Windows-x64.exe`;
        const url = `${downloadBase}${release.tag_name}/${name}`;
        const asset = release.assets.find(item => item?.name === name && item.state === 'uploaded' &&
            item.browser_download_url === url && /^sha256:[0-9a-f]{64}$/.test(item.digest));
        if (asset) latest = { version, sha256: asset.digest.slice('sha256:'.length) };
    }
    return latest;
}

function showUpdate(message, apply) {
    if (document.getElementById(updateId)) return;
    const notice = document.createElement('aside');
    notice.id = updateId;
    notice.className = 'sy-app-update';
    notice.setAttribute('aria-label', 'Actualización de ServeYourself');
    notice.innerHTML = `<p role="status"></p><div>
        <button type="button" class="sy-config-primary">Actualizar</button>
        <button type="button" class="sy-config-secondary">Más tarde</button>
    </div>`;
    const status = notice.querySelector('p');
    const [update, later] = notice.querySelectorAll('button');
    status.textContent = message;
    update.onclick = async () => {
        update.disabled = later.disabled = true;
        status.textContent = 'Preparando la actualización…';
        try {
            const result = await apply();
            if (result) status.textContent = result;
        } catch (error) {
            status.textContent = error.message || 'No se pudo actualizar. Intenta de nuevo.';
        } finally {
            update.disabled = later.disabled = false;
        }
    };
    later.onclick = () => notice.remove();
    document.body.append(notice);
}

function readLastCheck(storage) {
    try { return JSON.parse(storage.getItem(sessionKey)); } catch { return null; }
}

function saveLastCheck(storage, value) {
    try { storage.setItem(sessionKey, JSON.stringify(value)); } catch {}
}

async function checkNative(bridge, manual) {
    if (document.getElementById(updateId)) return;
    try {
        const installed = await bridge.getAppInfo();
        if (!installed) return;
        let last = readLastCheck(window.sessionStorage);
        if (manual || !last || last.installed !== installed.version || Date.now() - last.at >= checkInterval) {
            const response = await fetch(releasesUrl, {
                cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000)
            });
            if (!response.ok) throw new Error('No se pudo consultar la versión.');
            last = { installed: installed.version, at: Date.now(), release: findNativeRelease(await response.json(), installed) };
            saveLastCheck(window.sessionStorage, last);
        }
        const release = last.release;
        if (!release) {
            if (manual) window.alert('Ya tienes la versión más reciente de ServeYourself.');
            return;
        }
        showUpdate(`ServeYourself ${release.version} está disponible.`, async () => {
            await bridge.installUpdate(release);
            return installed.platform === 'android' ? 'Confirma la actualización en Android.' : 'ServeYourself se reiniciará para actualizarse.';
        });
    } catch {
        if (manual) window.alert('No se pudo buscar una actualización. Revisa tu conexión e intenta de nuevo.');
    }
}

export async function checkNativeUpdate(bridge, manual = false) {
    if (!currentCheck) currentCheck = checkNative(bridge, manual).finally(() => { currentCheck = null; });
    return currentCheck;
}

export function watchWebUpdate(serviceWorker, registration) {
    function offerUpdate() {
        const worker = registration.waiting;
        if (!worker || !serviceWorker.controller) return;
        showUpdate('Hay una nueva versión de ServeYourself.', async () => {
            const timeout = AbortSignal.timeout(15000);
            await new Promise((resolve, reject) => {
                serviceWorker.addEventListener('controllerchange', resolve, { once: true, signal: timeout });
                timeout.addEventListener('abort', () => reject(new Error('No se pudo activar la versión nueva. Intenta de nuevo.')), { once: true });
                const pending = registration.waiting;
                if (pending) pending.postMessage({ type: 'SY_ACTIVATE_UPDATE' });
                else resolve();
            });
            window.location.reload();
        });
    }
    function check() {
        offerUpdate();
        if (!registration.waiting) registration.update().then(offerUpdate).catch(() => {});
    }
    registration.addEventListener('updatefound', () => {
        registration.installing?.addEventListener('statechange', offerUpdate);
    });
    window.addEventListener('pageshow', check);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    check();
}
