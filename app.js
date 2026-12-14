window.serveYourselfNative = window.serveYourselfDesktop || window.serveYourselfAndroid;

const SUPABASE_URL = '__SY_SUPABASE_URL__';
const SUPABASE_KEY = '__SY_SUPABASE_PUBLISHABLE_KEY__';

window.serveYourself = {
    supabase: window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: {
            ...(window.serveYourselfNative ? { flowType: 'pkce' } : {}),
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: !window.SY_PASSWORD_RECOVERY_PAGE,
            storage: window.localStorage
        }
    }),

    escapeHtml(value) {
        return String(value ?? '').replace(/[&<>'"]/g, character => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            "'": '&#39;',
            '"': '&quot;'
        })[character]);
    },

    safeImageUrl(value) {
        if (!value) return '';
        try {
            const url = new URL(value, window.location.origin);
            return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
        } catch {
            return '';
        }
    },

    async reconcileMercadoPagoOrder(orderId, paymentId = null, settlementOnly = false) {
        const webhookUrl = new URL(`${SUPABASE_URL}/functions/v1/mercado-pago-webhook`);
        webhookUrl.searchParams.set('order_id', String(orderId));
        if (paymentId) webhookUrl.searchParams.set('payment_id', String(paymentId));
        if (settlementOnly) webhookUrl.searchParams.set('action', 'settlement');
        const { data: { session } } = await this.supabase.auth.getSession();
        if (!session?.access_token) throw new Error('Sesión requerida para verificar el pago.');
        return fetch(webhookUrl.toString(), {
            method: 'GET',
            headers: { Authorization: `Bearer ${session.access_token}`, apikey: SUPABASE_KEY }
        });
    },

    isSignedOutError(error) {
        return error?.name==='AuthSessionMissingError'||error?.status===401||['refresh_token_not_found','refresh_token_already_used','session_not_found','bad_jwt','user_not_found'].includes(error?.code);
    },

    showAccessRetry(message) {
        let panel = document.getElementById('sy-access-retry');
        if (!panel) {
            panel = document.createElement('section');
            panel.id = 'sy-access-retry'; panel.className = 'sy-access-retry';
            panel.setAttribute('role','alert');
            const text = document.createElement('p'); text.dataset.message = 'true';
            const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Reintentar';
            button.onclick = () => window.location.reload();
            panel.append(text,button); document.body.prepend(panel);
        }
        panel.querySelector('[data-message]').textContent = message;
    },

    async requireUser() {
        let user, error;
        try { const result = await this.supabase.auth.getUser(); user = result.data?.user; error = result.error; }
        catch (failure) { error = failure; }
        if (error || !user) {
            if (error && !this.isSignedOutError(error)) this.showAccessRetry('No se pudo verificar tu sesión. Revisa la conexión y reintenta.');
            else window.location.replace('index.html');
            return null;
        }
        const page = (window.location.pathname || '').split('/').pop();
        if (['restaurante.html','delivery-tracking.html','eliminar-cuenta.html','unirse.html','repartidor-registro.html'].includes(page)) this.renderPersonalNavigation();
        this.initPushNotifications(user);
        window.BusinessImages?.applyPending(this.supabase,user).then(url=>{if(url)window.dispatchEvent?.(new CustomEvent('sy:business-image-updated',{detail:{userId:user.id,url}}));}).catch(()=>{});
        return user;
    },

    async verifiedPaymentOrder(orderId) {
        const {data,error} = await this.supabase.from('orders').select('id,payment_status,status').eq('id',orderId).single();
        if (error || !data) throw new Error('No se pudo comprobar el estado guardado del pago. Reintenta desde tus pedidos.');
        return data;
    },

    async getRestaurantAccess() {
        const { data, error } = await this.supabase.rpc('get_my_restaurant_access');
        if (error) throw error;
        const access = Array.isArray(data) ? (data[0] || null) : data;
        if (!access) return null;
        const settings = await this.supabase.from('public_restaurants').select('delivery_enabled').eq('id',access.restaurant_id).single();
        if (settings.error) throw settings.error;
        return {...access,delivery_enabled:settings.data?.delivery_enabled === true};
    },

    async getOrCreateProfile(user) {
        if (!user?.id) throw new Error('No se recibió un usuario válido.');

        const existing = await this.supabase
            .from('profiles')
            .select('role')
            .eq('id', user.id)
            .maybeSingle();
        if (existing.error) throw existing.error;
        if (existing.data) return existing.data;

        const metadata = user.user_metadata || {};
        const role = metadata.role === 'negocio' ? 'negocio' : 'cliente';
        const emailName = String(user.email || '').split('@')[0];
        const profile = {
            id: user.id,
            full_name: String(metadata.full_name || metadata.name || metadata.preferred_username || emailName || 'Usuario').slice(0, 120),
            email: user.email || null,
            phone: String(metadata.phone || '').slice(0, 30),
            role,
            business_name: role === 'negocio' ? String(metadata.business_name || 'Mi restaurante').slice(0, 120) : null,
            address: role === 'negocio' ? String(metadata.address || '').slice(0, 250) : null,
            open_time: role === 'negocio' ? (metadata.open_time || null) : null,
            close_time: role === 'negocio' ? (metadata.close_time || null) : null,
            avatar_url: metadata.avatar_url || metadata.picture || null,
            rating: 5
        };

        const created = await this.supabase
            .from('profiles')
            .insert(profile)
            .select('role')
            .single();

        if (!created.error) return created.data;

        // El trigger de Auth puede terminar entre la consulta y el insert.
        // En ese caso recuperamos el perfil que acaba de crear.
        if (created.error.code === '23505') {
            const retry = await this.supabase
                .from('profiles')
                .select('role')
                .eq('id', user.id)
                .single();
            if (retry.error) throw retry.error;
            return retry.data;
        }

        throw created.error;
    },

    canManageRestaurant(access) {
        return ['owner', 'manager'].includes(access?.staff_role);
    },

    restaurantHome(access) {
        if (!access) return 'menu.html';
        if (this.canManageRestaurant(access)) return 'funciones.html';
        if (access.staff_role === 'cashier' && access.can_close_accounts) return 'caja.html';
        if (access.staff_role === 'kitchen' && access.can_view_kitchen) return 'cocina.html';
        if (access.staff_role === 'waiter' && access.can_create_orders) return 'pos.html';
        if (access.can_deliver_orders && access.delivery_enabled) return 'repartidor.html';
        if (access.can_manage_delivery && access.delivery_enabled) return 'delivery.html';
        if (access.can_create_orders) return 'pos.html';
        if (access.can_close_accounts) return 'caja.html';
        if (access.can_view_kitchen) return 'cocina.html';
        return 'funciones.html';
    },

    restaurantDeniedDestination(access) {
        if (window.location.pathname.endsWith('/clientes.html') && access?.can_close_accounts) return 'caja.html#credit';
        return this.restaurantHome(access);
    },

    async requireRestaurantAccess(allowedRoles = ['owner', 'manager', 'waiter', 'kitchen', 'cashier', 'driver']) {
        const user = await this.requireUser();
        if (!user) return null;
        try {
            const access = await this.getRestaurantAccess();
            if (!access || (!allowedRoles.includes(access.staff_role) &&
                !(allowedRoles.includes('owner') && this.canManageRestaurant(access)))) {
                alert('Tu cuenta no tiene permiso para entrar a esta sección.');
                window.location.replace(this.restaurantDeniedDestination(access));
                return null;
            }
            return { user, ...access };
        } catch (error) {
            this.showAccessRetry('No fue posible comprobar el acceso del personal. Revisa la conexión y reintenta.');
            return null;
        }
    },

    async requireRestaurantPermission(permission) {
        const user = await this.requireUser();
        if (!user) return null;
        try {
            const access = await this.getRestaurantAccess();
            const allowed = this.canManageRestaurant(access) || Boolean(access?.[permission]);
            if (!allowed) {
                alert('Tu cuenta no tiene permiso para entrar a esta sección.');
                window.location.replace(this.restaurantDeniedDestination(access));
                return null;
            }
            return { user, ...access };
        } catch (error) {
            this.showAccessRetry('No fue posible comprobar tus permisos. Revisa la conexión y reintenta.');
            return null;
        }
    },

    goBack(fallback = 'index.html') {
        let internalPrevious=false;
        try {
            const previous=new URL(document.referrer);
            const page=previous.pathname.split('/').pop()||'index.html';
            internalPrevious=previous.origin===window.location.origin && !['index.html','registro.html','recuperar.html'].includes(page);
        } catch {}
        if (internalPrevious && window.history.length > 1) window.history.back();
        else window.location.href = fallback;
    },

    requestBack() {
        const request = new CustomEvent('sy:back-request', { cancelable: true });
        if (!window.dispatchEvent(request)) return;
        const access = this._currentRestaurantAccess;
        const fallback = access ? this.restaurantHome(access) : 'index.html';
        this.goBack(fallback);
    },

    enableSwipeBack() {
        if (this._swipeBackEnabled || !document.body) return;
        this._swipeBackEnabled = true;
        const indicator = document.createElement('div');
        indicator.className = 'sy-swipe-back-indicator no-print';
        indicator.textContent = '←';
        indicator.setAttribute('aria-hidden', 'true');
        document.body.appendChild(indicator);
        let startX = 0, startY = 0, startedAt = 0, tracking = false;
        document.addEventListener('touchstart', event => {
            const touch = event.touches[0];
            tracking = Boolean(touch && touch.clientX <= 32 && !document.querySelector('dialog[open]'));
            if (!tracking) return;
            startX = touch.clientX; startY = touch.clientY; startedAt = Date.now();
        }, { passive: true });
        document.addEventListener('touchmove', event => {
            if (!tracking) return;
            const touch = event.touches[0], dx = touch.clientX - startX, dy = Math.abs(touch.clientY - startY);
            if (dx > 18 && dy < 70) indicator.classList.add('is-visible');
            if (dy > 90 || dx < -10) { tracking = false; indicator.classList.remove('is-visible'); }
        }, { passive: true });
        document.addEventListener('touchend', event => {
            if (!tracking) return;
            const touch = event.changedTouches[0], dx = touch.clientX - startX, dy = Math.abs(touch.clientY - startY), elapsed = Date.now() - startedAt;
            tracking = false; indicator.classList.remove('is-visible');
            if (dx >= 80 && dy <= 70 && elapsed <= 900) this.requestBack();
        }, { passive: true });
        document.addEventListener('touchcancel', () => { tracking = false; indicator.classList.remove('is-visible'); }, { passive: true });
    },

    ensureGlobalBackButton() {
        if (!document.body || !document.querySelector) return;
        const page = (window.location.pathname || '/index.html').split('/').pop() || 'index.html';
        const mainPages = ['menu-publico.html', 'index.html', 'menu.html', 'admin.html', 'pos.html', 'caja.html', 'cocina.html', 'delivery.html', 'repartidor.html', 'cuenta.html', 'platform-admin.html'];
        const detailPages = ['restaurante.html','delivery-tracking.html','productos.html','estaciones.html','equipo.html','clientes.html','reportes.html','qr.html','unirse.html'];
        if (mainPages.includes(page) || !detailPages.includes(page) || document.querySelector('[data-sy-back], .sy-global-back, #restaurant-nav')) return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sy-global-back no-print';
        button.dataset.syBack = 'true';
        button.setAttribute('aria-label', 'Volver a la vista anterior');
        button.setAttribute('title', 'Volver');
        button.innerHTML = '<span aria-hidden="true">←</span><span>Volver</span>';
        button.addEventListener('click', () => this.goBack(this._currentRestaurantAccess ? this.restaurantHome(this._currentRestaurantAccess) : 'menu.html'));
        document.body.appendChild(button);
    },

    workFeatures(access) {
        if (!access) return [];
        const canManage = this.canManageRestaurant(access);
        const features = [];
        if (canManage) features.push({ href: 'admin.html?section=productos', label: 'Productos', icon: 'products', description: 'Administra tu menú y disponibilidad.' });
        if (canManage || access.can_create_orders) features.push({ href: 'pos.html', label: 'Meseros', icon: 'orders', description: 'Mesas, cuentas abiertas y nuevas rondas.' });
        if (canManage || access.can_close_accounts) features.push({ href: 'caja.html', label: 'Caja', icon: 'cash', description: 'Cobros, turnos y cuentas.' });
        if (canManage || access.can_view_kitchen) features.push({ href: 'cocina.html', label: 'Cocina', icon: 'kitchen', description: 'Prepara y entrega comandas.' });
        if (access.delivery_enabled && (canManage || access.can_manage_delivery)) features.push({ href: 'delivery.html', label: 'Delivery', icon: 'delivery', description: 'Despacho, repartidores y entregas.' });
        if (canManage) features.push(
            { href: 'equipo.html', label: 'Personal y mesas', icon: 'people', description: 'Invitaciones, permisos y salón.' },
            { href: 'inventario.html', label: 'Estaciones', icon: 'kitchen', description: 'Crea categorías del menú y organiza las estaciones de cocina.' },
            { href: 'reportes.html', label: 'Reportes', icon: 'chart', description: 'Ventas y resultados del restaurante.' },
            { href: 'clientes.html', label: 'Clientes', icon: 'people', description: 'Promociones, reservas y lealtad.' },
            { href: 'qr.html', label: 'Menú QR', icon: 'grid', description: 'Imprime el acceso al menú público.' },
            { href: 'admin.html?section=config', label: 'Configuración', icon: 'settings', description: 'Horarios, pagos y datos del negocio.' }
        );
        return features;
    },

    workBottomItems(access) {
        const home = this.restaurantHome(access);
        const features = this.workFeatures(access);
        const primary = features.filter(item => ['pos.html','caja.html','cocina.html','delivery.html'].includes(item.href) && item.href !== home).slice(0, 2);
        return [{ href: home, label: 'Inicio', icon: 'home' }, ...primary, ...(home === 'funciones.html' ? [] : [{ href: 'funciones.html', label: 'Funciones', icon: 'grid' }]), { href: 'cuenta.html', label: 'Cuenta', icon: 'account' }];
    },

    navigationIcon(name) {
        const paths = {
            home: '<path d="m3 10 9-7 9 7v10H15v-7H9v7H3Z"/>',
            account: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
            grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
            orders: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h4"/>',
            cash: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="12" cy="12" r="3"/>',
            kitchen: '<path d="M5 12a4 4 0 0 1 1-8 6 6 0 0 1 12 0 4 4 0 0 1 1 8v8H5ZM5 16h14"/>',
            delivery: '<path d="M3 6h11v12H3ZM14 10h4l3 4v4h-7"/><circle cx="7" cy="19" r="2"/><circle cx="18" cy="19" r="2"/>',
            products: '<path d="m3 7 9-4 9 4v10l-9 4-9-4ZM3 7l9 4 9-4M12 11v10"/>',
            people: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M18 15a5 5 0 0 1 3 5"/>',
            chart: '<path d="M4 3v18h17M8 16v-5M13 16V6M18 16v-8"/>',
            settings: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/>',
            heart: '<path d="M20 4a5 5 0 0 0-8 2 5 5 0 0 0-8-2C-2 10 12 21 12 21S26 10 20 4Z"/>'
        };
        return `<svg class="sy-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[name] || paths.grid}</svg>`;
    },

    renderBottomNavigation(items, options = {}) {
        const id = options.id || 'sy-work-bottom-nav';
        let nav = document.getElementById(id);
        if (!nav) { nav = document.createElement('nav'); nav.id = id; document.body.appendChild(nav); }
        nav.className = `sy-role-bottom-nav no-print${options.dark ? ' sy-role-bottom-nav-dark' : ''}`;
        nav.setAttribute('aria-label', options.label || 'Navegación de trabajo');
        nav.style.setProperty('--nav-columns', items.length);
        const page = (window.location.pathname || '/index.html').split('/').pop();
        nav.innerHTML = items.map(item => `<a href="${this.escapeHtml(item.href)}" ${item.href.split('?')[0] === page ? 'aria-current="page"' : ''}>${this.navigationIcon(item.icon)}<span>${this.escapeHtml(item.label)}</span></a>`).join('');
        document.body.classList.add('sy-has-bottom-nav');
        if (window.ResizeObserver && document.body.style) {
            this._bottomNavObserver?.disconnect();
            const measure = () => document.body.style.setProperty('--sy-bottom-nav-height', `${nav.getBoundingClientRect().height}px`);
            this._bottomNavObserver = new window.ResizeObserver(measure);
            this._bottomNavObserver.observe(nav);
            measure();
        }
        this.ensureGlobalBackButton();
    },

    renderRestaurantNavigation(access, options = {}) {
        if (!access) return;
        this._currentRestaurantAccess = access;
        const container = document.getElementById(options.containerId || 'restaurant-nav');
        if (container) container.textContent = access.staff_role === 'owner' ? 'Propietario' : ({ waiter: 'Mesero', kitchen: 'Cocina', cashier: 'Caja', manager: 'Encargado', driver: 'Repartidor' }[access.staff_role] || 'Personal');
        this.renderBottomNavigation(this.workBottomItems(access), { dark: Boolean(options.dark) });
    },

    renderPersonalNavigation() {
        this.renderBottomNavigation([
            { href: 'menu.html', label: 'Inicio', icon: 'home' },
            { href: 'menu.html?section=favoritos', label: 'Favoritos', icon: 'heart' },
            { href: 'cuenta.html?mode=personal', label: 'Cuenta', icon: 'account' }
        ], { id: 'sy-personal-bottom-nav', label: 'Navegación principal' });
    },

    async enableWorkNotifications() {
        try {
            const allowed = await this.requestPushPermission();
            alert(allowed ? 'Notificaciones activadas.' : 'No se concedió permiso para notificaciones.');
        } catch (error) {
            alert(error.message);
        }
    },

    async installApp() {
        if (window.serveYourselfNative?.installUpdate) {
            const { checkNativeUpdate } = await import('./app-updates.js');
            return checkNativeUpdate(window.serveYourselfNative, true);
        }
        const { userAgent = '', platform = '', maxTouchPoints = 0, userAgentData } = window.navigator;
        const platforms = `${userAgentData?.platform || ''} ${platform}`;
        const isiOS = /iPhone|iPad|iPod/i.test(userAgent) ||
            (/Mac/i.test(platforms) && maxTouchPoints > 1);
        const android = !isiOS && /Android/i.test(`${platforms} ${userAgent}`);
        const windows = !isiOS && !android && /Windows|Win32|Win64/i.test(`${platforms} ${userAgent}`);
        const standalone = window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
        if (window.serveYourselfNative || (standalone && !android && !windows)) {
            alert('ServeYourself ya está instalada en este dispositivo.');
            return;
        }
        if (isiOS) {
            alert('En Safari toca Compartir → Agregar a pantalla de inicio.');
            return;
        }
        if (android || windows) {
            const platformName = android ? 'Android' : 'Windows';
            const releases = 'https://github.com/Yoaby23/serveyourself-app/releases/download/';
            const url = releases + (android
                ? 'android-v0.3.1/ServeYourself-Android-0.3.1.apk'
                : 'windows-v0.3.1/ServeYourself-0.3.1-Windows-x64.exe');
            const steps = android
                ? 'Abre el APK desde Descargas. Si Android te pide permiso para instalar desde el navegador o la app de archivos, autoriza esa fuente y toca Instalar. Si ya tienes el APK anterior de ServeYourself, toca Actualizar.'
                : 'En tu PC con Windows de 64 bits, abre el archivo .exe desde Descargas y sigue el asistente. Después abre ServeYourself desde el menú Inicio.';
            if (document.getElementById('sy-install-download')) return;
            const dialog = document.createElement('dialog');
            if (typeof dialog.showModal !== 'function') {
                alert(steps);
                window.location.assign(url);
                return;
            }
            dialog.id = 'sy-install-download';
            dialog.className = 'sy-order-dialog';
            dialog.setAttribute('aria-labelledby', 'sy-install-title');
            dialog.innerHTML = `<h2 id="sy-install-title">Instalar en ${platformName}</h2>
                <p>${steps}</p>
                <form method="dialog" class="flex flex-wrap items-center justify-end gap-3">
                    <button type="submit" class="sy-config-secondary" autofocus>Cerrar</button>
                    <a href="${url}" target="_blank" rel="noopener" download class="sy-config-primary">Descargar de nuevo</a>
                </form>`;
            dialog.addEventListener('close', () => dialog.remove(), { once: true });
            document.body.appendChild(dialog);
            dialog.showModal();
            dialog.querySelector('a').click();
            return;
        }
        if (!this._installPrompt) {
            alert('En un navegador compatible, abre el menú y elige Instalar aplicación. En Safari para Mac, usa Archivo → Agregar al Dock.');
            return;
        }
        this._installPrompt.prompt();
        await this._installPrompt.userChoice;
        this._installPrompt = null;
    },

    async signOut() {
        try { await this.logoutPushNotifications(); }
        catch(error){ console.warn('No se pudo cerrar la conexión de avisos',error); }
        const {error}=await this.supabase.auth.signOut();
        if(error){alert('No se pudo cerrar la sesión. Revisa tu conexión e intenta nuevamente.');return;}
        window.location.replace('index.html');
    },

    async initPushNotifications(user) {
        const appId = window.APP_CONFIG?.oneSignalAppId;
        if (!appId || !user) return false;
        if (!this._pushReady) {
            this._pushReady = new Promise((resolve, reject) => {
                let finished = false;
                const fail = error => { if (finished) return; finished = true; clearTimeout(timer); reject(error); };
                const timer = setTimeout(() => fail(new Error('No se pudo conectar con las notificaciones. Revisa tu conexión o bloqueador y recarga la app.')), 15000);
                window.OneSignalDeferred = window.OneSignalDeferred || [];
                window.OneSignalDeferred.push(async OneSignal => {
                    if (finished) return;
                    try {
                        await OneSignal.init({ appId, serviceWorkerPath: 'sw.js' });
                        await OneSignal.login(user.id);
                        if (finished) return;
                        if (window.Notification?.permission === 'granted') {
                            await OneSignal.User.PushSubscription.optIn();
                            window.localStorage.removeItem('sy-install-push-pending');
                        }
                        finished = true; clearTimeout(timer); this._pushSDK = OneSignal; window.dispatchEvent?.(new CustomEvent('sy:push-state')); resolve(OneSignal);
                    } catch (error) { fail(new Error('No se pudieron preparar las notificaciones: ' + (error.message || 'Recarga la app.'))); }
                });
                if (!document.querySelector('script[data-onesignal]')) {
                    const script = document.createElement('script');
                    script.src = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
                    script.defer = true; script.dataset.onesignal = 'true';
                    script.onerror = () => fail(new Error('El navegador no pudo cargar las notificaciones. Revisa tu conexión o bloqueador y recarga la app.'));
                    document.head.appendChild(script);
                }
            });
        }
        try { await this._pushReady; this._pushError=null; return true; }
        catch(error){
            this._pushError=error;
            this._pushReady=null;
            document.querySelector('script[data-onesignal]')?.remove?.();
            return false;
        }
    },

    async requestPushPermission() {
        if (this._pushError) {const error=this._pushError;this._pushError=null;throw error;}
        if (!window.APP_CONFIG?.oneSignalAppId) throw new Error('Las notificaciones no están configuradas');
        if (window.Notification?.permission === 'denied') throw new Error('Las notificaciones están bloqueadas. En los permisos de este sitio cambia Notificaciones a Permitir y recarga la app.');
        const ios = /iphone|ipad|ipod/i.test(window.navigator.userAgent || '') || (/Macintosh/.test(window.navigator.userAgent || '') && window.navigator.maxTouchPoints > 1);
        if (ios && !window.matchMedia?.('(display-mode: standalone)').matches && !window.navigator.standalone) throw new Error('En iPhone o iPad agrega la app a la pantalla de inicio desde Safari, ábrela desde su icono y vuelve a activar las notificaciones.');
        if (!this._pushSDK) {
            if (!this._pushReady) {
                const {data:{user}} = await this.supabase.auth.getUser();
                if (!user) throw new Error('Inicia sesión para activar las notificaciones.');
                await this.initPushNotifications(user);
            }
            await this._pushReady;
            throw new Error('Las notificaciones están listas. Pulsa Activar notificaciones nuevamente para solicitar el permiso.');
        }
        const sdk = this._pushSDK;
        if (!sdk.Notifications.isPushSupported()) throw new Error('Este navegador no admite notificaciones. Abre la app en un navegador compatible.');
        await sdk.Notifications.requestPermission();
        if (!sdk.Notifications.permission) return false;
        await sdk.User.PushSubscription.optIn();
        if (!sdk.User.PushSubscription.optedIn) throw new Error('El permiso está concedido, pero no se pudo activar la suscripción. Recarga y vuelve a intentarlo.');
        window.dispatchEvent?.(new CustomEvent('sy:push-state'));
        return true;
    },

    async logoutPushNotifications() {
        if (this._pushSDK) await this._pushSDK.logout();
    }

};

if (!document.querySelector('link[rel="manifest"]')) {
    const manifest = document.createElement('link');
    manifest.rel = 'manifest';
    manifest.href = 'manifest.webmanifest';
    document.head.appendChild(manifest);
}
[
    ['theme-color', '#f97316'],
    ['mobile-web-app-capable', 'yes'],
    ['apple-mobile-web-app-capable', 'yes'],
    ['apple-mobile-web-app-status-bar-style', 'default'],
    ['apple-mobile-web-app-title', 'ServeYourself']
].forEach(([name, content]) => {
    if (document.querySelector(`meta[name="${name}"]`)) return;
    const meta = document.createElement('meta');
    meta.name = name;
    meta.content = content;
    document.head.appendChild(meta);
});
if (!document.querySelector('link[rel="apple-touch-icon"]')) {
    const appleIcon = document.createElement('link');
    appleIcon.rel = 'apple-touch-icon';
    appleIcon.href = 'logo.png';
    document.head.appendChild(appleIcon);
}
if (!window.serveYourselfNative && 'serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', async () => {
        try {
            const registration = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
            if (window.navigator.standalone || window.matchMedia?.('(display-mode: standalone)').matches) {
                const { watchWebUpdate } = await import('./app-updates.js');
                watchWebUpdate(navigator.serviceWorker, registration);
            }
        } catch {}
    });
}
if (window.serveYourselfNative?.installUpdate) {
    const checkUpdate = () => import('./app-updates.js')
        .then(({ checkNativeUpdate }) => checkNativeUpdate(window.serveYourselfNative)).catch(() => {});
    window.addEventListener('load', () => {
        document.querySelectorAll('[data-sy-install]').forEach(button => {
            button.textContent = 'Buscar actualizaciones';
        });
        checkUpdate();
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });
}
window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    window.serveYourself._installPrompt = event;
});
// A browser permission prompt needs its own tap, including on an installed PWA.
async function showInstalledPermissions(afterInstall = false) {
    if (window.serveYourselfAndroid) return;
    const installed = afterInstall || window.navigator?.standalone || window.matchMedia?.('(display-mode: standalone)').matches;
    if (!installed) return;
    const ios = navigator.standalone === true || /iPhone|iPad|iPod/i.test(navigator.userAgent || '');
    if (ios && !navigator.geolocation) return;

    const locationKey = 'sy-location-permission-granted';
    const dismissedKey = 'sy-installed-permissions-dismissed';
    function remembered(key) {
        try { return window.localStorage.getItem(key) === '1'; } catch { return false; }
    }
    function rememberLocation(allowed) {
        try {
            if (allowed) window.localStorage.setItem(locationKey, '1');
            else window.localStorage.removeItem(locationKey);
        } catch {}
    }
    const dismissed = () => !ios && remembered(dismissedKey);
    if (dismissed()) return;
    const existing = document.getElementById('installed-permissions');
    if (existing) {
        await existing.recheckPermissions();
        return;
    }

    let locationAllowed = remembered(locationKey);
    let locationPermission, notificationPermission;
    let disposed = false, requestingLocation = false, requestingPush = false;
    let locationMessage = '', pushMessage = '';
    let locationTimer;
    let permissionCheck = 0;
    async function readPermissions() {
        const check = ++permissionCheck;
        let timer;
        const limit = new Promise(resolve => { timer = setTimeout(resolve, 500); });
        const query = name => Promise.race([
            Promise.resolve().then(() => navigator.permissions?.query({name})).catch(() => undefined),
            limit
        ]);
        const [location, notification] = await Promise.all([
            query('geolocation'),
            ios ? undefined : query('notifications')
        ]);
        clearTimeout(timer);
        if (disposed || check !== permissionCheck) return;
        locationPermission = location;
        notificationPermission = notification;
        // A remembered grant only affects onboarding. The browser still controls location access.
        if (location?.state === 'granted' || location?.state === 'denied') {
            locationAllowed = location.state === 'granted';
            rememberLocation(locationAllowed);
        }
    }
    function notificationsAllowed() {
        return Boolean(window.Notification) &&
            (window.Notification.permission === 'granted' || notificationPermission?.state === 'granted');
    }
    await readPermissions();
    if (locationAllowed && (ios || notificationsAllowed())) return;
    if (dismissed() || document.getElementById('installed-permissions')) return;

    const panel = document.createElement(ios ? 'aside' : 'dialog');
    if (!ios && typeof panel.showModal !== 'function') return;
    panel.id = 'installed-permissions';
    panel.setAttribute('aria-labelledby', 'installed-permissions-title');
    panel.innerHTML = ios ? `
        <button type="button" data-permission="location">
            <span id="installed-permissions-title">Ubicación desactivada</span>
            <span>Permitir ubicación</span>
        </button>
        <p role="status" aria-live="polite" hidden></p>
    ` : `
        <h2 id="installed-permissions-title">Prepara tu app</h2>
        <p>Activa las notificaciones sobre tus pedidos y permite usar tu ubicación cuando la necesites. Puedes seguir usando la app y configurarlos más tarde.</p>
        <button type="button" data-permission="push">Activar notificaciones</button>
        <button type="button" data-permission="location">Permitir ubicación</button>
        <p role="status" aria-live="polite"></p>
        <button type="button" data-finish>Ahora no</button>
    `;
    const push = ios ? null : panel.querySelector('[data-permission="push"]');
    const geo = panel.querySelector('[data-permission="location"]');
    const status = panel.querySelector('[role="status"]');

    function refresh() {
        if (disposed) return;
        const notifications = notificationsAllowed();
        if (push) {
            push.hidden = notifications || !window.Notification;
            push.disabled = requestingPush;
        }
        geo.hidden = locationAllowed || !navigator.geolocation;
        geo.disabled = requestingLocation;
        if (locationAllowed && (ios || notifications)) {
            if (ios) cleanUp();
            else panel.close();
            return;
        }

        const locationStatus = locationMessage || (!ios && locationPermission?.state === 'denied'
            ? 'Revisa el permiso de ubicación de la app en los ajustes del dispositivo.'
            : '');
        const pushStatus = window.Notification?.permission === 'denied'
            ? 'Revisa el permiso de notificaciones en los ajustes del dispositivo.'
            : pushMessage;
        status.textContent = [!locationAllowed && locationStatus, !ios && !notifications && pushStatus].filter(Boolean).join(' ');
        status.hidden = !status.textContent;
    }

    let observedPermissions = [];
    function stopObservingPermissions() {
        for (const permission of observedPermissions) permission?.removeEventListener?.('change', recheck);
    }
    function observePermissions() {
        stopObservingPermissions();
        observedPermissions = [locationPermission, notificationPermission];
        for (const permission of observedPermissions) permission?.addEventListener?.('change', recheck);
    }
    async function recheck() {
        if (disposed) return;
        await readPermissions();
        if (disposed) return;
        observePermissions();
        refresh();
    }
    const onVisibility = () => { if (document.visibilityState !== 'hidden') recheck(); };
    panel.recheckPermissions = recheck;

    if (push) push.onclick = async () => {
        if (disposed || requestingPush || !window.Notification) return;
        requestingPush = true;
        pushMessage = '';
        refresh();
        try {
            const permission = await window.Notification.requestPermission();
            if (permission === 'granted') {
                try { window.localStorage.setItem('sy-install-push-pending', '1'); } catch {}
                refresh();
                await window.serveYourself._pushSDK?.User.PushSubscription.optIn();
            }
        } catch {
            pushMessage = 'No se pudieron activar las notificaciones. Revisa los ajustes e inténtalo de nuevo.';
        } finally {
            requestingPush = false;
            refresh();
        }
    };

    geo.onclick = () => {
        if (disposed || requestingLocation || locationAllowed || !navigator.geolocation) return;
        if (locationPermission?.state === 'granted') return recheck();
        requestingLocation = true;
        locationMessage = 'Solicitando ubicación…';
        refresh();

        let finished = false;
        function finishRequest() {
            if (disposed || finished) return false;
            finished = true;
            clearTimeout(locationTimer);
            requestingLocation = false;
            return true;
        }
        function onLocationGranted() {
            if (!finishRequest()) return;
            locationAllowed = true;
            rememberLocation(true);
            refresh();
        }
        async function onLocationError(error) {
            if (!finishRequest()) return;
            if (error?.code === 1) {
                locationAllowed = false;
                rememberLocation(false);
                locationMessage = ios
                    ? 'Si iOS no muestra el permiso, revisa Localización en los ajustes del dispositivo.'
                    : 'Revisa el permiso de ubicación de la app en los ajustes del dispositivo.';
            } else {
                locationMessage = 'No se pudo obtener tu ubicación. Puedes intentarlo de nuevo.';
            }
            refresh();
            if (error?.code !== 1) await recheck();
        }

        // Request directly from the tap, even when Permissions API is unavailable.
        if (ios) locationTimer = setTimeout(() => onLocationError({code: 3}), 12000);
        try {
            navigator.geolocation.getCurrentPosition(onLocationGranted, onLocationError, {
                enableHighAccuracy: false,
                timeout: 10000,
                maximumAge: 60000
            });
        } catch (error) {
            onLocationError(error);
        }
    };

    function cleanUp() {
        disposed = true;
        clearTimeout(locationTimer);
        window.removeEventListener('focus', recheck);
        window.removeEventListener('pageshow', recheck);
        document.removeEventListener?.('visibilitychange', onVisibility);
        stopObservingPermissions();
        panel.remove();
    }
    if (!ios) {
        function dismiss() {
            try { window.localStorage.setItem(dismissedKey, '1'); } catch {}
            panel.close();
        }
        panel.querySelector('[data-finish]').onclick = dismiss;
        panel.addEventListener('cancel', event => {
            event.preventDefault();
            dismiss();
        });
        panel.addEventListener('close', cleanUp);
    }
    window.addEventListener('focus', recheck);
    window.addEventListener('pageshow', recheck);
    document.addEventListener?.('visibilitychange', onVisibility);
    observePermissions();
    if (ios) {
        panel.className = 'no-print';
        document.body.prepend(panel);
    } else {
        document.body.appendChild(panel);
        panel.showModal();
    }
    refresh();
}
window.addEventListener('load', () => showInstalledPermissions());
window.addEventListener('appinstalled', () => { window.serveYourself._installPrompt = null; showInstalledPermissions(true); });
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        window.serveYourself.ensureGlobalBackButton();
        window.serveYourself.enableSwipeBack();
    });
} else {
    window.serveYourself.ensureGlobalBackButton();
    window.serveYourself.enableSwipeBack();
}

// Keep the app viewport stable while retaining scrolling and in-map controls.
// Browser menus and OS accessibility magnification remain outside app control.
(() => {
    const preventPageZoom = event => {
        if (event.cancelable) event.preventDefault();
    };
    ['gesturestart', 'gesturechange'].forEach(type => {
        document.addEventListener(type, preventPageZoom, { passive: false });
    });
    document.addEventListener('touchmove', event => {
        // Leaflet handles its own map gestures; these do not scale the page.
        if (event.touches.length > 1 && !event.target?.closest?.('.leaflet-container')) {
            preventPageZoom(event);
        }
    }, { passive: false });
    document.addEventListener('wheel', event => {
        if (event.ctrlKey || event.metaKey) preventPageZoom(event);
    }, { passive: false });
    document.addEventListener('keydown', event => {
        if ((event.ctrlKey || event.metaKey) && ['+', '-', '=', '0'].includes(event.key)) {
            preventPageZoom(event);
        }
    });
})();

// Existing back links use the actual in-app history; href is only a direct-entry fallback.
document.addEventListener('click', event => {
    const link=event.target?.closest?.('a[data-sy-back]');
    if(!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button>0)return;
    event.preventDefault();
    window.serveYourself.goBack(link.getAttribute('href')||'menu.html');
});

const selectControls=document.createElement('script');
selectControls.src='select-controls.js';selectControls.defer=true;document.head.appendChild(selectControls);
const dateControls=document.createElement('script');
dateControls.src='date-controls.js';dateControls.defer=true;document.head.appendChild(dateControls);
const timeControls=document.createElement('script');
timeControls.src='time-controls.js';timeControls.defer=true;document.head.appendChild(timeControls);

const notificationControls=document.createElement('script');
notificationControls.src='notification-controls.js';notificationControls.defer=true;document.head.appendChild(notificationControls);
