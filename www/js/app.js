// ============================================================
//  PACAS AMERICANAS v2.9 — PRODUCTION READY
//  Arquitectura: Módulos lógicos robustos en archivo único
//  1. UTILIDADES  |  2. SERVICIOS  |  3. ESTADO
//  4. HISTORIAL   |  5. AUTENTICACIÓN  |  6. NAVEGACIÓN
//  7. MODALES     |  8. INVENTARIO (CRUD)  |  9. VENTAS (POS)
//  10. DEVOLUCIONES  |  11. CONFIGURACIÓN  |  12. EXPORTAR/IMPORTAR
//  13. RENDERIZADO  |  14. INICIALIZACIÓN
// ============================================================

const $ = id => document.getElementById(id);
const BUSINESS_TZ = 'America/Mexico_City';
const todayISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const nowISO = () => new Date().toISOString();
const uid = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2,10)}`);
const fmtMoney = (n) => '$' + (Number(n) || 0).toFixed(2);

// Escapa texto para inserciones seguras en innerHTML
function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Escapa cadenas para incluirlas como literales JS en atributos onclick
function jsStringEscape(str) {
    return String(str)
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/\"/g, '\\"')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '');
}

function addNotification(type, message, meta = {}) {
    const notif = { id: uid(), type, message, date: todayISO(), time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), read: false, ...meta };
    AppState.notifications.unshift(notif);
    Core.DataStore.set('notifications', AppState.notifications);
    Core.EventBus.emit('notifications:new', notif);
    return notif;
}

function showToast(msg, icon = '✅') {    const toast = $('toast');
    if(!toast) return;
    $('toast-msg').textContent = msg;
    $('toast-icon').textContent = icon;
    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 2800);
}

function clearValidationErrors() {
    ['paca-code-error','paca-qty-error','paca-cost-error','paca-price-error','sale-qty-error'].forEach(id => {
        const el = $(id);
        if(el) el.classList.add('hidden');
    });
}

// ═══════════════════════════════════════════════════════════
// 2. NÚCLEO CENTRAL (CORE) — ARQUITECTURA POR MÓDULOS
//   - EventBus:      sistema de eventos (módulos desacoplados)
//   - DataStore:     API interna / capa de datos (sin tocar BD)
//   - ModuleManager: registro de módulos independientes
//   - Core:          fachada que coordina todos los módulos
// ═══════════════════════════════════════════════════════════
const Core = (function () {

    // ── 2.1 EventBus: publicador/suscriptor ─────────────────
    const EventBus = {
        _listeners: {},
        on(event, fn) {
            (this._listeners[event] = this._listeners[event] || []).push(fn);
            return () => this.off(event, fn);
        },
        off(event, fn) {
            if (this._listeners[event]) {
                this._listeners[event] = this._listeners[event].filter(f => f !== fn);
            }
        },
        once(event, fn) {
            const wrapper = (data) => { this.off(event, wrapper); fn(data); };
            this.on(event, wrapper);
        },
        emit(event, data) {
            (this._listeners[event] || []).slice().forEach(fn => {
                try { fn(data); } catch (e) { console.error(`[EventBus:${event}]`, e); }
            });
        }
    };

    // ── 2.2 DataStore: API interna / capa de datos ──────────
    // Define las entidades del dominio. Un módulo NUNCA accede
    // directamente a localStorage ni manipula AppState por su cuenta;
    // usa esta capa, que además emite eventos al cambiar datos.
    const DataStore = {
        entities: {
            inventory:    { key: 'pacas_inventory',    read: () => AppState.inventory,    apply: v => { AppState.inventory = v; } },
            sales:        { key: 'pacas_sales',        read: () => AppState.sales,        apply: v => { AppState.sales = v; } },
            history:      { key: 'pacas_history',      read: () => AppState.history,      apply: v => { AppState.history = v; } },
            categories:   { key: 'pacas_categories',   read: () => AppState.categories,   apply: v => { AppState.categories = v; } },
            branches:     { key: 'pacas_branches',     read: () => AppState.branches,     apply: v => { AppState.branches = v; } },
            user:         { key: 'pacas_user',         read: () => AppState.user,         apply: v => { AppState.user = v; } },
            suppliers:    { key: 'pacas_suppliers',    read: () => AppState.suppliers,    apply: v => { AppState.suppliers = v; } },
            customers:    { key: 'pacas_customers',    read: () => AppState.customers,    apply: v => { AppState.customers = v; } },
            promotions:   { key: 'pacas_promotions',   read: () => AppState.promotions,   apply: v => { AppState.promotions = v; } },
            layaways:     { key: 'pacas_layaways',     read: () => AppState.layaways,     apply: v => { AppState.layaways = v; } },
            notifications:{ key: 'pacas_notifications',read: () => AppState.notifications,apply: v => { AppState.notifications = v; } }
        },
        get(entity) {
            const def = this.entities[entity];
            if (!def) throw new Error(`DataStore: entidad desconocida "${entity}"`);
            return def.read();
        },
        set(entity, value) {
            const def = this.entities[entity];
            if (!def) throw new Error(`DataStore: entidad desconocida "${entity}"`);
            def.apply(value);
            // La persistencia autoritativa está en el servidor. localStorage nunca guarda datos de negocio.
            if (typeof ServerAPI !== 'undefined') ServerAPI.persistEntity(entity, value).catch(handleServerError);
            EventBus.emit('data:' + entity, value);
            EventBus.emit('data:any', { entity, value });
            return value;
        },
        update(entity, updater) {
            return this.set(entity, updater(this.get(entity)));
        },
        query(fn) {
            return fn(this.get('inventory'), this.get('sales'), this);
        },
        // Parámetros/escalares que no son entidades de dominio
        setSetting(key, value) {
            if (typeof ServerAPI !== 'undefined') ServerAPI.persistSetting(key, value).catch(handleServerError);
            EventBus.emit('setting:' + key, value);
            return value;
        },
        getSetting(key, fallback) {
            return ServerAPI.settings[key] ?? fallback;
        }
    };

    // ── 2.3 ModuleManager: registro de módulos independientes ─
    const modules = {};
    function registerModule(name, definition) {
        if (modules[name]) console.warn(`Core: el módulo "${name}" ya está registrado`);
        const unsubscribers = [];
        const ctx = {
            name,
            bus: EventBus,
            api: DataStore,
            state: definition.state || {}
        };
        if (definition.subscribe) {
            Object.keys(definition.subscribe).forEach(event => {
                const fn = definition.subscribe[event];
                unsubscribers.push(EventBus.on(event, data => fn(ctx, data)));
            });
        }
        const instance = Object.assign(
            { name, ctx, destroy: () => unsubscribers.forEach(u => u()) },
            definition.public || {}
        );
        modules[name] = instance;
        if (typeof definition.init === 'function') definition.init(ctx, instance);
        return instance;
    }
    function getModule(name) { return modules[name]; }

    // ── 2.4a PluginManager: sistema de extensiones ──────────
    // Los plugins extienden el núcleo sin modificarlo: se suscriben
    // a eventos y acceden a la API. Se pueden activar/desactivar.
    const plugins = {};
    function registerPlugin(name, definition) {
        const ctx = { bus: EventBus, api: DataStore, name };
        const plugin = Object.assign({ name, ctx, enabled: definition.enabled !== false, version: '1.0.0' }, definition);
        plugins[name] = plugin;
        if (plugin.enabled && typeof plugin.onEnable === 'function') {
            try { plugin.onEnable(ctx); } catch (e) { console.error(`[Plugin:${name}]`, e); }
        }
        return plugin;
    }
    function getPlugin(name) { return plugins[name]; }
    function setPluginEnabled(name, enabled) {
        const p = plugins[name];
        if (!p) return false;
        p.enabled = enabled;
        if (enabled && typeof p.onEnable === 'function') p.onEnable(p.ctx);
        if (!enabled && typeof p.onDisable === 'function') p.onDisable(p.ctx);
        EventBus.emit('plugins:changed', { name, enabled });
        return true;
    }
    function listPlugins() { return Object.keys(plugins).map(n => plugins[n]); }

    // ── 2.4b Roles y permisos por módulo (RBAC) ────────────
    const Permissions = {
        // plan gratuito vs pro (monetización) + roles por módulo
        ROLES: {
            admin:  { inventory: true, sales: true, suppliers: true, customers: true, reports: true, cash: true, settings: true, ai: true, backup: true, plugins: true },
            cajero: { inventory: false, sales: true, suppliers: false, customers: true, reports: false, cash: true, settings: false, ai: false, backup: false, plugins: false },
            lector: { inventory: true, sales: false, suppliers: false, customers: true, reports: true, cash: false, settings: false, ai: false, backup: false, plugins: false }
        },
        PLAN_FEATURES: {
            free: ['inventory', 'sales', 'customers', 'reports', 'cash', 'settings'],
            pro:  ['inventory', 'sales', 'suppliers', 'customers', 'reports', 'cash', 'settings', 'ai', 'backup', 'plugins', 'sync', 'pos']
        },
        can(role, module) {
            const r = this.ROLES[role] || this.ROLES.lector;
            return !!r[module];
        },
        planHas(feature) {
            return this.PLAN_FEATURES[AppState.plan]?.includes(feature) || false;
        }
    };

    // ── 2.4 Facade pública ──────────────────────────────────
    return { EventBus, DataStore, registerModule, getModule, registerPlugin, getPlugin, setPluginEnabled, listPlugins, Permissions };
})();

// ═══════════════════════════════════════════════════════════
// 3. SERVICIOS
// ═══════════════════════════════════════════════════════════
const StorageService = {
    // Solo preferencias no sensibles del dispositivo. Nunca se usa para inventario, ventas,
    // credenciales, roles ni claves API.
    save(key, data) {
        const allowed = ['pacas_theme','pacas_theme_accent','pacas_theme_font','pacas_theme_text_size','pacas_compact_mode'];
        if (!allowed.includes(key)) return;
        try { localStorage.setItem(key, JSON.stringify(data)); } catch (e) { console.error('Storage UI:', e); }
    },
    load(key, fallback) {
        const allowed = ['pacas_theme','pacas_theme_accent','pacas_theme_font','pacas_theme_text_size','pacas_compact_mode'];
        if (!allowed.includes(key)) return fallback;
        try { const d=localStorage.getItem(key); return d ? JSON.parse(d) : fallback; } catch { return fallback; }
    }
};

const ServerAPI = {
    csrf: null,
    role: 'lector',
    settings: {},
    stateLoaded: false,
    async request(path, options={}) {
        const headers = new Headers(options.headers || {});
        if (options.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type','application/json');
        if (this.csrf) headers.set('X-CSRF-Token', this.csrf);
        const res = await fetch(path, { ...options, headers, credentials:'same-origin', cache:'no-store' });
        const data = await res.json().catch(()=>({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        return data;
    },
    async bootstrap() {
        const r = await fetch('/api/auth/status', {credentials:'same-origin', cache:'no-store'});
        const d = await r.json();
        this.csrf=d.csrf||null; this.role=d.role||'lector';
        if (d.authenticated && d.state) this.applyState(d.state);
        this.stateLoaded=!!d.authenticated;
        return d.authenticated;
    },
    applyState(state) {
        if (!state) return;
        const copy = structuredClone ? structuredClone(state) : JSON.parse(JSON.stringify(state));
        Object.keys(copy).forEach(k => { if (k in AppState && k !== 'cart') AppState[k] = copy[k]; });
        AppState.stockAlertThreshold = copy.settings?.stockAlertThreshold ?? 5;
        AppState.themeMode = copy.settings?.themeMode ?? StorageService.load('pacas_theme','dark');
        AppState.themeAccent = copy.settings?.themeAccent ?? StorageService.load('pacas_theme_accent','violet');
        AppState.themeFont = copy.settings?.themeFont ?? StorageService.load('pacas_theme_font','inter');
        AppState.themeTextSize = copy.settings?.themeTextSize ?? StorageService.load('pacas_theme_text_size','medium');
        AppState.compactMode = copy.settings?.compactMode ?? StorageService.load('pacas_compact_mode',false);
        AppState.currentUserRole = this.role;
        AppState.plan = 'free';
        AppState.aiKey = '';
        this.settings = copy.settings || {};
        this.settings.cashOpen = copy.cashOpen || {};
    },
    async unlock(pin) {
        const d=await this.request('/api/auth/unlock',{method:'POST',body:JSON.stringify({pin})});
        this.csrf=d.csrf; this.role=d.role; this.applyState(d.state); return d;
    },
    async changePin(current,next){ return this.request('/api/auth/change-pin',{method:'POST',body:JSON.stringify({current,next})}); },
    async persistEntity(entity,value){
        const allowed=['categories','branches','user','suppliers','customers','promotions','notifications','settings'];
        if(entity==='history') return this.request('/api/audit',{method:'POST',body:JSON.stringify({action:'CLIENTE',details:'Actualización de historial solicitada por UI'})}).catch(()=>{});
        if(!allowed.includes(entity)) return;
        const d=await this.request('/api/state/'+entity,{method:'PUT',body:JSON.stringify({value})});
        if(d.state) this.applyState(d.state);
    },
    async persistSetting(key,value){
        const allowedMap={pacas_stock_threshold:'stockAlertThreshold',pacas_theme:'themeMode',pacas_theme_accent:'themeAccent',pacas_theme_font:'themeFont',pacas_theme_text_size:'themeTextSize',pacas_compact_mode:'compactMode'};
        const target=allowedMap[key]; if(!target)return;
        const settings={...this.settings,[target]:value}; this.settings=settings;
        const d=await this.request('/api/state/settings',{method:'PUT',body:JSON.stringify({value:settings})}); if(d.state)this.applyState(d.state);
    },
    async command(path,payload){ const d=await this.request(path,{method:'POST',body:JSON.stringify(payload)}); if(d.state)this.applyState(d.state); return d; },
    async askAI(query){ return this.request('/api/ai',{method:'POST',body:JSON.stringify({query})}); },
    async exportBackup(){ return this.request('/api/export'); },
    async importBackup(state){ return this.request('/api/import',{method:'POST',body:JSON.stringify({state})}); }
};
function handleServerError(err){ console.error(err); showToast(err.message || 'Error de servidor','❌'); }

const AppState = {
    user: { name: 'Administrador', email: '' },
    categories: ['Camisas','Pantalones','Chamarras','Vestidos','Zapatos','Accesorios'],
    branches: ['Principal','Sucursal 1'],
    inventory: [], sales: [], history: [], suppliers: [], customers: [], promotions: [], layaways: [], notifications: [],
    stockAlertThreshold: 5,
    themeMode: StorageService.load('pacas_theme','dark'),
    themeAccent: StorageService.load('pacas_theme_accent','violet'),
    themeFont: StorageService.load('pacas_theme_font','inter'),
    themeTextSize: StorageService.load('pacas_theme_text_size','medium'),
    compactMode: StorageService.load('pacas_compact_mode',false),
    selectedCategory: 'Todas', selectedBranch: 'Todos', newPacaCategory:'Camisas', newPacaBranch:'Principal', newPacaQuality:5,
    editingPacaId:null, refundSaleId:null, cart:[], currentUserRole:'lector', plan:'free', aiKey:'', activeTab:'dashboard'
};

// ═══════════════════════════════════════════════════════════
// 4. HISTORIAL DE MOVIMIENTOS
// ═══════════════════════════════════════════════════════════
function addToHistory(action, details, meta = {}) {
    const entry = {
        id: Date.now() + Math.random().toString(36).slice(2, 7),
        timestamp: nowISO(),
        date: todayISO(),
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        action,
        details,
        ...meta
    };
    AppState.history.unshift(entry);
    // El historial autoritativo lo genera el servidor. La entrada local solo mantiene la UI inmediata.

}

// ═══════════════════════════════════════════════════════════
// 5. AUTENTICACIÓN Y SEGURIDAD
// ═══════════════════════════════════════════════════════════
function showLockScreen() {
    $('lock-screen').classList.remove('hidden'); $('lock-pin').value=''; $('lock-error').classList.add('hidden');
    $('lock-hint').textContent='Ingresa el PIN de acceso configurado en el servidor.';
    setTimeout(() => $('lock-pin').focus(), 100);
}
function hideLockScreen(){ $('lock-screen').classList.add('hidden'); renderAll(); }
async function checkPin(){
    const input=$('lock-pin').value.trim(); const err=$('lock-error');
    if(!/^\d{4,12}$/.test(input)){ err.textContent='El PIN debe tener 4 a 12 dígitos.'; err.classList.remove('hidden'); return; }
    try{ const d=await ServerAPI.unlock(input); err.classList.add('hidden'); AppState.currentUserRole=d.role; hideLockScreen(); showToast('Acceso autorizado','🔐'); applyRoleGating(); }
    catch(e){ err.textContent='PIN incorrecto o acceso bloqueado.'; err.classList.remove('hidden'); $('lock-pin').value=''; $('lock-pin').focus(); }
}
async function handleChangePin(){
    const current=$('pin-current').value.trim(), nuevo=$('pin-new').value.trim(), errorEl=$('pin-modal-error'); errorEl.classList.add('hidden');
    if(!/^\d{4,12}$/.test(nuevo)){ errorEl.textContent='El nuevo PIN debe tener entre 4 y 12 dígitos.'; errorEl.classList.remove('hidden'); return; }
    try{ await ServerAPI.changePin(current,nuevo); closeModal('modal-pin'); showToast('PIN actualizado con éxito','🔐'); $('pin-current').value=''; $('pin-new').value=''; }
    catch(e){ errorEl.textContent=e.message||'No se pudo cambiar el PIN.'; errorEl.classList.remove('hidden'); }
}

function switchTab(tabId) {
    ['dashboard', 'inventory', 'sales', 'customers', 'suppliers', 'layaways', 'promotions', 'reports', 'config'].forEach(t => {
        const view = $(`view-${t}`);
        const nav = $(`nav-${t}`);
        if(view) view.classList.add('hidden');
        if(nav) nav.className = "nav-btn flex flex-col items-center gap-1 text-gray-400 hover:text-gray-200 transition";
    });

    const targetView = $(`view-${tabId}`);
    const targetNav = $(`nav-${tabId}`);
    if(targetView) targetView.classList.remove('hidden');
    if(targetNav) targetNav.className = "nav-btn flex flex-col items-center gap-1 text-violet-400 transition";
    AppState.activeTab = tabId;
    renderAll();
}

// ═══════════════════════════════════════════════════════════
// 7. MODALES
// ═══════════════════════════════════════════════════════════
function openModal(modalId) {
    const modal = $(modalId);
    if(modal) modal.classList.remove('hidden');
    if(modalId === 'modal-paca') renderModalPacaPills();
    if(modalId === 'modal-sale') renderSaleSelect();
    if(modalId === 'modal-history') renderHistory();
}

function closeModal(modalId) {
    const modal = $(modalId);
    if(modal) modal.classList.add('hidden');
    if(modalId === 'modal-paca') {
        AppState.editingPacaId = null;
        clearValidationErrors();
    }
}

function setQuality(val) {
    AppState.newPacaQuality = val;
    const texts = ['', 'Baja', 'Regular', 'Buena', 'Muy Buena', 'Excelente'];
    const qText = $('quality-text');
    if(qText) qText.textContent = texts[val];
    const stars = document.querySelectorAll('#star-rating span');
    stars.forEach((s, idx) => { s.style.opacity = idx < val ? '1' : '0.3'; });
}

function renderModalPacaPills() {
    const catContainer = $('modal-category-pills');
    if(catContainer) {
        catContainer.innerHTML = AppState.categories.map(c => `
            <button type="button" data-cat="${escapeHtml(c)}" class="px-3 py-1.5 rounded-xl text-xs font-medium transition ${AppState.newPacaCategory === c ? 'bg-violet-600 text-white' : 'bg-white/5 text-gray-400 border border-white/10'}">${escapeHtml(c)}</button>
        `).join('');

        // attach listeners
        catContainer.querySelectorAll('button[data-cat]').forEach(btn => {
            btn.addEventListener('click', () => selectModalCategory(btn.dataset.cat));
        });
    }

    const branchContainer = $('modal-branch-pills');
    if(branchContainer) {
        branchContainer.innerHTML = AppState.branches.map(b => `
            <button type="button" data-branch="${escapeHtml(b)}" class="px-3 py-1.5 rounded-xl text-xs font-medium transition ${AppState.newPacaBranch === b ? 'bg-emerald-600 text-white' : 'bg-white/5 text-gray-400 border border-white/10'}">${escapeHtml(b)}</button>
        `).join('');

        branchContainer.querySelectorAll('button[data-branch]').forEach(btn => {
            btn.addEventListener('click', () => selectModalBranch(btn.dataset.branch));
        });
    }
}

function addCategoryFromModal() {
    const input = $('paca-new-category');
    if(!input) return;
    const val = input.value.trim();
    if(!val) return;
    if(!AppState.categories.includes(val)) {
        AppState.categories.push(val);
        Core.DataStore.set('categories', AppState.categories);
    }
    AppState.newPacaCategory = val;
    input.value = '';
    renderModalPacaPills();
    renderConfig();
    showToast('Categoría agregada', '✅');
}

function selectModalCategory(cat) { AppState.newPacaCategory = cat; renderModalPacaPills(); }
function selectModalBranch(branch) { AppState.newPacaBranch = branch; renderModalPacaPills(); }

// ═══════════════════════════════════════════════════════════
// 8. INVENTARIO — CRUD
// ═══════════════════════════════════════════════════════════
function openCreatePaca() {
    AppState.editingPacaId = null;
    $('modal-paca-title').textContent = 'Nueva Paca';
    $('btn-save-paca').textContent = 'Agregar Paca';
    $('paca-code').value = '';
    $('paca-custom-name').value = '';
    $('paca-quantity').value = 1;
    $('paca-cost').value = '';
    $('paca-price').value = '';
    $('paca-stock-alert').value = AppState.stockAlertThreshold;
    AppState.newPacaQuality = 5;
    AppState.newPacaCategory = AppState.categories[0] || 'Camisas';
    AppState.newPacaBranch = AppState.branches[0] || 'Principal';
    setQuality(5);
    clearValidationErrors();
    openModal('modal-paca');
}

function openEditPaca(id) {
    const paca = AppState.inventory.find(i => i.id === id);
    if(!paca) return;
    AppState.editingPacaId = id;
    $('modal-paca-title').textContent = 'Editar Paca';
    $('btn-save-paca').textContent = 'Guardar Cambios';
    $('paca-code').value = paca.code;
    $('paca-quantity').value = paca.quantity;
    $('paca-cost').value = paca.cost;
    $('paca-price').value = paca.price;
    $('paca-custom-name').value = paca.productName || '';
    $('paca-stock-alert').value = paca.stockAlert !== undefined ? paca.stockAlert : AppState.stockAlertThreshold;
    AppState.newPacaQuality = paca.quality;
    AppState.newPacaCategory = paca.category;
    AppState.newPacaBranch = paca.branch;
    setQuality(paca.quality);
    clearValidationErrors();
    openModal('modal-paca');
}

function validatePacaInputs(code, quantity, cost, price, stockAlert, excludeId = null) {
    clearValidationErrors();
    let valid = true;

    if(!code || code.length < 2) {
        $('paca-code-error').textContent = 'El código es obligatorio (mín. 2 caracteres).';
        $('paca-code-error').classList.remove('hidden');
        valid = false;
    } else {
        const duplicate = AppState.inventory.find(i => i.code.toLowerCase() === code.toLowerCase() && i.id !== excludeId);
        if(duplicate) {
            $('paca-code-error').textContent = 'Este código ya existe en el inventario.';
            $('paca-code-error').classList.remove('hidden');
            valid = false;
        }
    }

    if(isNaN(quantity) || quantity < 0) {
        $('paca-qty-error').classList.remove('hidden');
        valid = false;
    }
    if(isNaN(cost) || cost < 0) {
        $('paca-cost-error').classList.remove('hidden');
        valid = false;
    }
    if(isNaN(price) || price <= 0) {
        $('paca-price-error').classList.remove('hidden');
        valid = false;
    }
    return valid;
}

async function handleSavePaca() {
    const code=$('paca-code').value.trim().toUpperCase(), quantity=parseInt($('paca-quantity').value), cost=parseFloat($('paca-cost').value), price=parseFloat($('paca-price').value), stockAlert=parseInt($('paca-stock-alert').value)||AppState.stockAlertThreshold;
    const customName=$('paca-custom-name')?.value.trim()||'';
    if(!validatePacaInputs(code,quantity,cost,price,stockAlert)) return;
    const item={category:AppState.newPacaCategory,productName:customName||null,code,quality:AppState.newPacaQuality,quantity,cost,price,branch:AppState.newPacaBranch,stockAlert,status:'Disponible'};
    try{ const d=await ServerAPI.command('/api/commands/inventory',{action:'create',item}); ServerAPI.applyState(d.state); closeModal('modal-paca'); showToast('Paca agregada correctamente'); renderAll(); }
    catch(e){ showToast(e.message||'No se pudo guardar la paca','❌'); }
}

async function handleUpdatePaca() {
    const id=AppState.editingPacaId, paca=AppState.inventory.find(i=>String(i.id)===String(id)); if(!paca)return;
    const code=$('paca-code').value.trim().toUpperCase(), quantity=parseInt($('paca-quantity').value), cost=parseFloat($('paca-cost').value), price=parseFloat($('paca-price').value), stockAlert=parseInt($('paca-stock-alert').value)||AppState.stockAlertThreshold, customName=$('paca-custom-name')?.value.trim()||'';
    if(!validatePacaInputs(code,quantity,cost,price,stockAlert,id))return;
    const item={...paca,category:AppState.newPacaCategory,productName:customName||null,code,quality:AppState.newPacaQuality,quantity,cost,price,branch:AppState.newPacaBranch,stockAlert};
    try{ const d=await ServerAPI.command('/api/commands/inventory',{action:'update',item}); ServerAPI.applyState(d.state); closeModal('modal-paca'); showToast('Paca actualizada correctamente','✏️'); renderAll(); }catch(e){ showToast(e.message||'No se pudo actualizar','❌'); }
}

async function handleDeletePaca(id) {
    const paca=AppState.inventory.find(i=>String(i.id)===String(id)); if(!paca)return;
    if(!confirm(`¿Eliminar permanentemente la paca "${paca.code}"?\n\nNo se eliminará si tiene ventas históricas.`))return;
    try{ const d=await ServerAPI.command('/api/commands/inventory',{action:'delete',id}); ServerAPI.applyState(d.state); showToast('Paca eliminada','🗑️'); renderAll(); }catch(e){ showToast(e.message||'No se puede eliminar','❌'); }
}

function renderSaleSelect() {
    const select = $('sale-item-select');
    if(!select) return;
    const available = AppState.inventory.filter(i => i.quantity > 0);
    if(available.length === 0) {
        select.innerHTML = '<option value="">No hay pacas disponibles con stock</option>';
        return;
    }
    select.innerHTML = '<option value="">Seleccione una paca...</option>' + available.map(i => `
        <option value="${i.id}">[${escapeHtml(i.code)}] ${escapeHtml(i.productName || i.category)} - $${i.price.toFixed(2)} (Stock: ${i.quantity})</option>
    `).join('');
}

async function handleExecuteSale() {
    const selectEl = $('sale-item-select');
    const qtyEl = $('sale-qty');
    const errEl = $('sale-qty-error');
    if(!selectEl || !qtyEl || !errEl) return;

    const itemId = parseInt(selectEl.value);
    const qty = parseInt(qtyEl.value);
    const paymentMethod = $('sale-payment-method').value;

    errEl.classList.add('hidden');

    if(!itemId) { alert('Seleccione un artículo válido.'); return; }
    if(isNaN(qty) || qty <= 0) {
        errEl.textContent = 'La cantidad debe ser mayor a 0.';
        errEl.classList.remove('hidden');
        return;
    }

    const item = AppState.inventory.find(i => i.id === itemId);
    if(!item || item.quantity < qty) {
        errEl.textContent = 'Stock insuficiente para esta cantidad.';
        errEl.classList.remove('hidden');
        return;
    }

    const discountPct = parseFloat(($('sale-discount') && $('sale-discount').value) || 0);
    const customerId = ($('sale-customer') && $('sale-customer').value) || null;
    const credit = ($('sale-credit') && $('sale-credit').checked) || false;
    if (discountPct < 0 || discountPct > 100) { alert('Descuento inválido (0-100).'); return; }
    if (credit && !customerId) { alert('Selecciona un cliente para venta a crédito.'); return; }

    const sale = await registerSale({
        items: [{ pacaId: item.id, code: item.code, name: item.productName || item.category, price: item.price, qty, category: item.category }],
        customerId, discountPct, credit, paymentMethod
    });
    const total = sale.total;
    closeModal('modal-sale');
    if (credit && sale.remaining > 0) showToast('Venta a crédito registrada', '💳');
    else showToast('Venta registrada correctamente', '💰');
    renderAll();
}

function setFilterCategory(cat) {
    AppState.selectedCategory = cat;
    renderInventory();
}

function setSalesBranch(branch) {
    AppState.selectedBranch = branch;
    document.querySelectorAll('.branch-filter-btn').forEach(btn => {
        if(btn.textContent.trim() === branch) {
            btn.className = 'branch-filter-btn px-3 py-1.5 rounded-full bg-emerald-600 text-white font-medium transition whitespace-nowrap';
        } else {
            btn.className = 'branch-filter-btn px-3 py-1.5 rounded-full bg-white/5 text-gray-400 font-medium transition whitespace-nowrap';
        }
    });
    filterSales();
}

function filterInventory() { renderInventory(); }
function filterSales() { renderSales(); }
function clearSalesFilters() {
    const sSearch = $('sales-search');
    const dFrom = $('sales-date-from');
    const dTo = $('sales-date-to');
    if(sSearch) sSearch.value = '';
    if(dFrom) dFrom.value = '';
    if(dTo) dTo.value = '';
    AppState.selectedBranch = 'Todos';
    setSalesBranch('Todos');
}

// ═══════════════════════════════════════════════════════════
// 10. DEVOLUCIONES
// ═══════════════════════════════════════════════════════════
function openRefundModal(saleId) {
    const sale = AppState.sales.find(s => s.id === saleId);
    if(!sale) return;
    if(sale.refundedQty && sale.refundedQty >= sale.quantity) {
        showToast('Esta venta ya fue devuelta completamente', '⚠️');
        return;
    }
    AppState.refundSaleId = saleId;
    const maxRefund = sale.quantity - (sale.refundedQty || 0);
    $('refund-sale-info').textContent = `[${sale.code}] ${sale.category} — ${sale.quantity} u. vendidas · $${sale.total.toFixed(2)}`;
    $('refund-qty').value = 1;
    $('refund-qty').max = maxRefund;
    $('refund-reason').value = '';
    $('refund-qty-error').classList.add('hidden');
    openModal('modal-refund');
}

async function handleExecuteRefund(){
    const sale=AppState.sales.find(s=>String(s.id)===String(AppState.refundSaleId)); if(!sale)return;
    const qty=parseInt($('refund-qty').value), reason=$('refund-reason').value.trim(), maxRefund=sale.quantity-(sale.refundedQty||0); $('refund-qty-error').classList.add('hidden');
    if(!Number.isInteger(qty)||qty<=0||qty>maxRefund){$('refund-qty-error').textContent=`Cantidad inválida. Máximo: ${maxRefund}.`;$('refund-qty-error').classList.remove('hidden');return;}
    try{ const d=await ServerAPI.command('/api/commands/refund',{saleId:sale.id,qty,reason}); ServerAPI.applyState(d.state); closeModal('modal-refund'); showToast(`Devolución registrada · ${fmtMoney(d.refund.amount)}`,'↩️'); renderAll(); }catch(e){showToast(e.message||'No se pudo procesar la devolución','❌');}
}

function saveStockThreshold() {
    const val = parseInt($('global-stock-threshold').value);
    if(isNaN(val) || val < 0) {
        showToast('El umbral debe ser 0 o mayor', '⚠️');
        return;
    }
    AppState.stockAlertThreshold = val;
    Core.DataStore.setSetting('pacas_stock_threshold', val);
    addToHistory('CONFIG', `Umbral de stock bajo cambiado a ${val}`);
    renderAll();
    showToast('Umbral de stock actualizado');
}

function updateProfileHeader() {
    const openConfigBtn = $('btn-open-config');
    if(!openConfigBtn) return;
    const initials = AppState.user.name.split(' ').filter(Boolean).map(w => w[0].toUpperCase()).slice(0,2).join('') || 'US';
    if(AppState.user.avatar) {
        openConfigBtn.textContent = '';
        openConfigBtn.style.backgroundImage = `url('${AppState.user.avatar}')`;
        openConfigBtn.style.backgroundSize = 'cover';
        openConfigBtn.style.backgroundPosition = 'center';
    } else {
        openConfigBtn.textContent = initials;
        openConfigBtn.style.backgroundImage = '';
    }
}

function updateProfileAvatarPreview() {
    const preview = $('profile-avatar-preview');
    if(!preview) return;
    if(AppState.user.avatar) {
        preview.style.backgroundImage = `url('${AppState.user.avatar}')`;
        preview.style.backgroundSize = 'cover';
        preview.style.backgroundPosition = 'center';
        preview.textContent = '';
    } else {
        preview.style.backgroundImage = '';
        const initials = AppState.user.name.split(' ').filter(Boolean).map(w => w[0].toUpperCase()).slice(0,2).join('') || 'US';
        preview.textContent = initials;
    }
}

function applyAppearance() {
    const body = document.body;
    if(!body) return;
    body.classList.toggle('theme-light', AppState.themeMode === 'light');
    body.classList.toggle('theme-dark', AppState.themeMode !== 'light');
    body.dataset.accent = AppState.themeAccent;

    body.classList.toggle('font-mono-mode', AppState.themeFont === 'mono');
    body.classList.toggle('font-system-mode', AppState.themeFont === 'system');
    body.classList.toggle('font-inter-mode', AppState.themeFont === 'inter');

    body.classList.toggle('text-small', AppState.themeTextSize === 'small');
    body.classList.toggle('text-medium', AppState.themeTextSize === 'medium');
    body.classList.toggle('text-large', AppState.themeTextSize === 'large');

    body.classList.toggle('compact-mode', Boolean(AppState.compactMode));
    syncThemeButtons();
}

function setThemeMode(mode) {
    AppState.themeMode = mode;
    Core.DataStore.setSetting('pacas_theme', AppState.themeMode);
    applyAppearance();
    renderConfig();
}

function saveProfileSettings() {
    const nameInput = $('profile-name');
    const emailInput = $('profile-email');
    const avatarUrlInput = $('profile-avatar-url');
    if(!nameInput || !emailInput || !avatarUrlInput) return;

    const nameVal = nameInput.value.trim();
    const emailVal = emailInput.value.trim();
    const avatarVal = avatarUrlInput.value.trim();

    if(nameVal) AppState.user.name = nameVal;
    if(emailVal) AppState.user.email = emailVal;
    AppState.user.avatar = avatarVal || AppState.user.avatar || null;

    Core.DataStore.set('user', AppState.user);
    updateProfileHeader();
    updateProfileAvatarPreview();
    renderAll();
    addToHistory('CONFIG', 'Perfil de usuario actualizado');
    showToast('Perfil guardado', '💾');
}

function clearProfileAvatar() {
    AppState.user.avatar = null;
    Core.DataStore.set('user', AppState.user);
    $('profile-avatar-url').value = '';
    updateProfileHeader();
    updateProfileAvatarPreview();
    showToast('Avatar eliminado', '🗑️');
}

function handleProfileImageUpload(event) {
    const file = event.target.files && event.target.files[0];
    if(!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = function(e) {
        AppState.user.avatar = e.target.result;
        Core.DataStore.set('user', AppState.user);
        $('profile-avatar-url').value = AppState.user.avatar;
        updateProfileHeader();
        updateProfileAvatarPreview();
        showToast('Avatar cargado', '📷');
    };
    reader.readAsDataURL(file);
}

function syncThemeButtons() {
    const darkBtn = $('theme-dark-btn');
    const lightBtn = $('theme-light-btn');
    if(darkBtn) darkBtn.classList.toggle('active', AppState.themeMode === 'dark');
    if(lightBtn) lightBtn.classList.toggle('active', AppState.themeMode === 'light');
}

function saveThemeSettings() {
    const accentSelect = $('theme-accent-select');
    const fontSelect = $('theme-font-select');
    const textSizeSelect = $('theme-text-size-select');
    const compactCheckbox = $('theme-compact-mode');
    if(accentSelect) AppState.themeAccent = accentSelect.value;
    if(fontSelect) AppState.themeFont = fontSelect.value;
    if(textSizeSelect) AppState.themeTextSize = textSizeSelect.value;
    if(compactCheckbox) AppState.compactMode = compactCheckbox.checked;
    Core.DataStore.setSetting('pacas_theme', AppState.themeMode);
    Core.DataStore.setSetting('pacas_theme_accent', AppState.themeAccent);
    Core.DataStore.setSetting('pacas_theme_font', AppState.themeFont);
    Core.DataStore.setSetting('pacas_theme_text_size', AppState.themeTextSize);
    Core.DataStore.setSetting('pacas_compact_mode', AppState.compactMode);
    applyAppearance();
    renderConfig();
    addToHistory('CONFIG', `Apariencia cambiada a ${AppState.themeMode} / ${AppState.themeAccent} / ${AppState.themeFont} / ${AppState.themeTextSize}`);
    showToast('Apariencia actualizada', '🎨');
}

function addNewCategory() {
    const input = $('new-category-input');
    if(!input) return;
    const val = input.value.trim();
    if(val && !AppState.categories.includes(val)) {
        AppState.categories.push(val);
        Core.DataStore.set('categories', AppState.categories);
        input.value = '';
        addToHistory('CONFIG', `Categoría "${val}" agregada`);
        renderConfig();
        showToast('Categoría agregada');
    }
}

function deleteCategory(cat) {
    if(AppState.categories.length <= 1) { alert('Debe mantener al menos una categoría.'); return; }
    AppState.categories = AppState.categories.filter(c => c !== cat);
    Core.DataStore.set('categories', AppState.categories);
    addToHistory('CONFIG', `Categoría "${cat}" eliminada`);
    renderConfig();
    showToast('Categoría eliminada', '🗑️');
}

function addNewBranch() {
    const input = $('new-branch-input');
    if(!input) return;
    const val = input.value.trim();
    if(val && !AppState.branches.includes(val)) {
        AppState.branches.push(val);
        Core.DataStore.set('branches', AppState.branches);
        input.value = '';
        addToHistory('CONFIG', `Punto de venta "${val}" agregado`);
        renderConfig();
        showToast('Punto de venta agregado');
    }
}

function deleteBranch(branch) {
    if(AppState.branches.length <= 1) { alert('Debe mantener al menos un punto de venta.'); return; }
    AppState.branches = AppState.branches.filter(b => b !== branch);
    Core.DataStore.set('branches', AppState.branches);
    addToHistory('CONFIG', `Punto de venta "${branch}" eliminado`);
    renderConfig();
    showToast('Punto de venta eliminado', '🗑️');
}

// ═══════════════════════════════════════════════════════════
// 12. EXPORTAR / IMPORTAR
// ═══════════════════════════════════════════════════════════
async function exportData(){
    try{const d=await ServerAPI.exportBackup();const blob=new Blob([JSON.stringify(d.backup,null,2)],{type:'application/json'});downloadFile(`pacas_backup_${todayISO()}.json`,blob,'application/json');showToast('Respaldo exportado desde servidor','📥');}catch(e){showToast(e.message||'No se pudo exportar','❌');}
}
async function importData(event){
    const file=event.target.files[0];if(!file)return; if(file.size>5*1024*1024){showToast('El respaldo supera 5 MB','❌');event.target.value='';return;}
    try{const data=JSON.parse(await file.text());const d=await ServerAPI.importBackup(data.state||data);ServerAPI.applyState(d.state);showToast('Respaldo validado e importado','📤');renderAll();}catch(e){showToast(e.message||'Respaldo inválido','❌');}finally{event.target.value='';}
}

// ═══════════════════════════════════════════════════════════
// 12G. IMPORTAR / EXPORTAR CSV Y EXCEL (13, 41)
// ═══════════════════════════════════════════════════════════
function downloadFile(filename, content, mime) {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
    URL.revokeObjectURL(url);
}
function csvEscape(v) {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function exportInventoryCSV() {
    const header = ['Codigo', 'Nombre', 'Categoria', 'Cantidad', 'Costo', 'Precio', 'Sucursal', 'Proveedor', 'StockMin'];
    const rows = AppState.inventory.map(i => [
        i.code, i.productName || '', i.category, i.quantity, i.cost.toFixed(2), i.price.toFixed(2), i.branch,
        (AppState.suppliers.find(s => s.id === i.supplierId) || {}).name || '', i.stockAlert
    ].map(csvEscape).join(','));
    downloadFile(`inventario_${todayISO()}.csv`, '\uFEFF' + header.join(',') + '\n' + rows.join('\n'), 'text/csv');
    addToHistory('EXPORTACIÓN', 'Inventario exportado a CSV');
    showToast('Inventario exportado a CSV', '📤');
}
function exportInventoryExcel() {
    // Formato .xls (HTML) compatible con Excel sin librerías
    const header = ['Codigo', 'Nombre', 'Categoria', 'Cantidad', 'Costo', 'Precio', 'Sucursal', 'StockMin'];
    const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="UTF-8"></head><body><table border="1"><tr>${header.map(h => `<th>${h}</th>`).join('')}</tr>` +
        AppState.inventory.map(i => `<tr><td>${i.code}</td><td>${i.productName || ''}</td><td>${i.category}</td><td>${i.quantity}</td><td>${i.cost.toFixed(2)}</td><td>${i.price.toFixed(2)}</td><td>${i.branch}</td><td>${i.stockAlert}</td></tr>`).join('') +
        '</table></body></html>';
    downloadFile(`inventario_${todayISO()}.xls`, html, 'application/vnd.ms-excel');
    addToHistory('EXPORTACIÓN', 'Inventario exportado a Excel');
    showToast('Inventario exportado a Excel', '📊');
}
function parseCSV(text) {
    const rows = [];
    let row = [], cur = '', inQ = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (inQ) {
            if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
            else cur += ch;
        } else if (ch === '"') inQ = true;
        else if (ch === ',') { row.push(cur); cur = ''; }
        else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
        else if (ch !== '\r') cur += ch;
    }
    row.push(cur); if (row.length > 1 || row[0] !== '') rows.push(row);
    return rows;
}
function importInventoryCSV(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function (e) {
        const rows = parseCSV(String(e.target.result).replace(/^\uFEFF/, ''));
        if (rows.length < 2) { alert('Archivo vacío o formato inválido.'); return; }
        const hdr = rows[0].map(h => h.trim().toLowerCase());
        let added = 0, updated = 0;
        rows.slice(1).forEach(r => {
            const get = name => { const idx = hdr.indexOf(name); return idx >= 0 ? r[idx] : ''; };
            const code = (get('codigo') || '').trim().toUpperCase();
            if (!code) return;
            const cost = parseFloat(get('costo')) || 0, price = parseFloat(get('precio')) || 0;
            const qty = parseInt(get('cantidad')) || 0;
            const existing = AppState.inventory.find(i => i.code === code);
            if (existing) { existing.quantity = qty; existing.cost = cost; existing.price = price; updated++; }
            else AppState.inventory.push({ id: uid(), code, productName: get('nombre') || null, category: get('categoria') || 'General', quality: 3, quantity: qty, cost, price, branch: get('sucursal') || AppState.branches[0], stockAlert: parseInt(get('stockmin')) || AppState.stockAlertThreshold, status: 'Disponible' });
        });
        Core.DataStore.set('inventory', AppState.inventory);
        addToHistory('IMPORTACIÓN', `Inventario importado desde CSV (${added} nuevos, ${updated} actualizados)`);
        showToast(`CSV importado (${added} nuevos, ${updated} act.)`, '📥');
        renderAll();
    };
    reader.readAsText(file);
    event.target.value = '';
}

// ═══════════════════════════════════════════════════════════
// 12H. VENTA RÁPIDA — CARRITO (16) + CHECKOUT COMPLETO
//   Descuento (19), crédito (21), cliente (38), pago múltiple (23)
// ═══════════════════════════════════════════════════════════
function addToCart(pacaId, qty = 1) {
    const paca = AppState.inventory.find(i => i.id === pacaId);
    if (!paca || paca.quantity <= 0) return;
    const line = AppState.cart.find(l => l.pacaId === pacaId);
    const add = qty || 1;
    if (line) {
        if (line.qty + add > paca.quantity) { alert('Stock insuficiente en carrito.'); return; }
        line.qty += add;
    } else {
        AppState.cart.push({ pacaId, code: paca.code, name: paca.productName || paca.category, price: paca.price, qty: add, max: paca.quantity });
    }
    renderCart();
    showToast('Agregado al carrito', '🛒');
}
function removeFromCart(pacaId) {
    AppState.cart = AppState.cart.filter(l => l.pacaId !== pacaId);
    renderCart();
}
function changeCartQty(pacaId, delta) {
    const line = AppState.cart.find(l => l.pacaId === pacaId);
    if (!line) return;
    line.qty += delta;
    if (line.qty <= 0) AppState.cart = AppState.cart.filter(l => l.pacaId !== pacaId);
    else if (line.qty > line.max) { line.qty = line.max; showToast('Stock máximo en carrito', '⚠️'); }
    renderCart();
}
function openQuickSale() {
    renderCart();
    renderCartProducts();
    openModal('modal-cart');
}
function cartSubtotal() {
    return AppState.cart.reduce((a, l) => a + l.price * l.qty, 0);
}
function renderCart() {
    const list = $('cart-list');
    const totalEl = $('cart-total');
    if (!list) return;
    if (AppState.cart.length === 0) {
        list.innerHTML = `<p class="text-xs text-gray-500 text-center py-6">Carrito vacío. Toca un producto para agregar.</p>`;
        if (totalEl) totalEl.textContent = fmtMoney(0);
        return;
    }
    list.innerHTML = AppState.cart.map(l => `
        <div class="flex items-center gap-2 bg-white/5 border border-white/10 p-3 rounded-xl">
            <div class="flex-1 min-w-0">
                <p class="text-xs font-bold text-white truncate">[${escapeHtml(l.code)}] ${escapeHtml(l.name)}</p>
                <p class="text-[10px] text-gray-400">${fmtMoney(l.price)} c/u</p>
            </div>
            <div class="flex items-center gap-1.5">
                <button data-cart="${l.pacaId}" data-act="minus" class="w-6 h-6 rounded-lg bg-white/10 text-gray-200 text-xs">−</button>
                <span class="font-mono text-xs text-white w-6 text-center">${l.qty}</span>
                <button data-cart="${l.pacaId}" data-act="plus" class="w-6 h-6 rounded-lg bg-white/10 text-gray-200 text-xs">+</button>
            </div>
            <span class="font-mono text-xs text-emerald-400 w-16 text-right">${fmtMoney(l.price * l.qty)}</span>
            <button data-cart="${l.pacaId}" data-act="del" class="text-red-400 text-xs">🗑️</button>
        </div>
    `).join('');
    list.querySelectorAll('button[data-cart]').forEach(btn => {
        const id = parseInt(btn.dataset.cart);
        const act = btn.dataset.act;
        btn.addEventListener('click', () => {
            if (act === 'plus') changeCartQty(id, 1);
            if (act === 'minus') changeCartQty(id, -1);
            if (act === 'del') removeFromCart(id);
        });
    });
    if (totalEl) totalEl.textContent = fmtMoney(cartSubtotal());
}
function renderCartProducts() {
    const grid = $('cart-products');
    if (!grid) return;
    grid.innerHTML = AppState.inventory.filter(i => i.quantity > 0).map(i => {
        const disc = applyPromotionTo(i);
        return `
        <button data-qp="${i.id}" class="glass-card p-3 rounded-xl text-left border border-white/10 hover:border-violet-500/50 transition space-y-1">
            <p class="font-mono font-bold text-white text-xs truncate">[${escapeHtml(i.code)}]</p>
            <p class="text-[10px] text-gray-400 truncate">${escapeHtml(i.productName || i.category)}</p>
            <p class="text-[11px] font-bold text-emerald-400">${disc > 0 ? `<span class="line-through text-gray-500">${fmtMoney(i.price)}</span> ${fmtMoney(i.price - disc)}` : fmtMoney(i.price)}</p>
            <p class="text-[10px] text-gray-500">Stock: ${i.quantity}</p>
        </button>`;
    }).join('') || '<p class="text-xs text-gray-500 text-center col-span-2 py-4">Sin productos con stock</p>';
    grid.querySelectorAll('button[data-qp]').forEach(btn => {
        btn.addEventListener('click', () => addToCart(parseInt(btn.dataset.qp)));
    });
}
// Registra una venta con items; maneja stock, descuento, crédito, pagos, utilidad
async function registerSale({items,customerId,discountPct=0,credit=false,payments=[],paymentMethod='Efectivo',branch}){
    const d=await ServerAPI.command('/api/commands/sale',{items,customerId,discountPct,credit,payments,paymentMethod,branch}); ServerAPI.applyState(d.state); return d.sale;
}
async function handleCheckoutCart(){
    if(AppState.cart.length===0){alert('El carrito está vacío.');return;}
    const discountPct=parseFloat($('checkout-discount').value)||0, customerId=$('checkout-customer').value||null, credit=$('checkout-credit').checked;
    if(discountPct<0||discountPct>100){alert('Descuento inválido (0-100).');return;} if(credit&&!customerId){alert('Selecciona un cliente para venta a crédito.');return;}
    try{ await registerSale({items:AppState.cart.map(l=>({pacaId:l.pacaId,code:l.code,name:l.name,price:l.price,qty:l.qty,category:AppState.inventory.find(i=>String(i.id)===String(l.pacaId))?.category})),customerId,discountPct,credit,paymentMethod:'Pago mixto'}); AppState.cart=[]; closeModal('modal-cart'); showToast('Venta registrada','💰'); renderAll(); }catch(e){showToast(e.message||'No se pudo registrar la venta','❌');}
}
function renderCheckoutCustomers() {
    const sel = $('checkout-customer');
    if (!sel) return;
    sel.innerHTML = '<option value="">Mostrador (sin cliente)</option>' + AppState.customers.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
}

// ═══════════════════════════════════════════════════════════
// 12I. CORTE DIARIO DE CAJA (24)
// ═══════════════════════════════════════════════════════════
function saleEffective(s){
    const ratio=s.quantity>0?Math.max(0,(s.quantity-(s.refundedQty||0))/s.quantity):0;
    return {income:money((s.total||0)*ratio),cost:money((s.costSnapshot||0)*ratio),qty:Math.max(0,s.quantity-(s.refundedQty||0))};
}
function paymentBreakdown(s){
    if(Array.isArray(s.payments)&&s.payments.length){const m={};s.payments.forEach(p=>{const v=Math.max(0,Number(p.amount)||0);m[p.method||s.paymentMethod||'Efectivo']=(m[p.method||s.paymentMethod||'Efectivo']||0)+v;});return m;}
    if(s.credit)return {};
    return {[s.paymentMethod||'Efectivo']:Number(s.total)||0};
}
function dailySummary(date){
    const d=date||todayISO(), list=AppState.sales.filter(s=>s.date===d), methods={}; let income=0,cost=0,count=0;
    list.forEach(s=>{const e=saleEffective(s);income+=e.income;cost+=e.cost;count+=e.qty;const parts=paymentBreakdown(s);Object.entries(parts).forEach(([m,v])=>methods[m]=(methods[m]||0)+v*(s.quantity>0?Math.max(0,(s.quantity-(s.refundedQty||0))/s.quantity):0));});
    const cashOpen=Number(ServerAPI?.settings?.cashOpen?.[d]||0); const cashExpected=methods['Efectivo']||0;
    return {date:d,list,methods,income:money(income),cost:money(cost),profit:money(income-cost),count,cashOpen,cashExpected:money(cashExpected),cashCollected:money(cashExpected+cashOpen)};
}
function openCashRegister() {
    const sum = dailySummary();
    $('cash-date').textContent = sum.date;
    $('cash-open').value = sum.cashOpen;
    $('cash-income').textContent = fmtMoney(sum.income);
    $('cash-cost').textContent = fmtMoney(sum.cost);
    $('cash-profit').textContent = fmtMoney(sum.profit);
    $('cash-count').textContent = sum.count + ' ventas';
    const methods = $('cash-methods');
    methods.innerHTML = Object.entries(sum.methods).map(([m, v]) =>
        `<div class="flex justify-between text-xs py-1"><span class="text-gray-300">${escapeHtml(m)}</span><span class="font-mono text-white">${fmtMoney(v)}</span></div>`).join('') || '<p class="text-xs text-gray-500 text-center">Sin movimientos</p>';
    openModal('modal-cash');
}
async function saveCashOpen(){const val=parseFloat($('cash-open').value)||0;try{const d=await ServerAPI.command('/api/commands/cash/open',{amount:val});ServerAPI.applyState(d.state);ServerAPI.settings.cashOpen=d.state.cashOpen||{};showToast('Fondo inicial guardado','💵');openCashRegister();}catch(e){showToast(e.message||'No se pudo abrir caja','❌');}}
async function closeCashRegister(){const sum=dailySummary();if(!confirm(`¿Cerrar caja del día ${sum.date}?\nIngresos: ${fmtMoney(sum.income)}\nUtilidad: ${fmtMoney(sum.profit)}`))return;const declared=parseFloat(prompt('Efectivo contado al cierre:',sum.cashCollected))||0;try{await ServerAPI.command('/api/commands/cash/close',{date:sum.date,declared});closeModal('modal-cash');showToast('Caja cerrada y registrada','🧾');}catch(e){showToast(e.message||'No se pudo cerrar caja','❌');}}

// ═══════════════════════════════════════════════════════════
// 12J. ANALYTICS Y GRÁFICOS (25-35) + REPORTES (36-41)
// ═══════════════════════════════════════════════════════════
function svgBars(labels, values, color = '#8b5cf6') {
    const max = Math.max(...values, 1);
    const w = 24, gap = 8, height = 90;
    const bars = labels.map((l, i) => {
        const h = Math.round((values[i] / max) * (height - 12));
        const x = i * (w + gap);
        return `<rect x="${x}" y="${height - h}" width="${w}" height="${h}" rx="4" fill="${color}" opacity="0.9"/>
            <text x="${x + w / 2}" y="${height + 10}" font-size="7" fill="#9ca3af" text-anchor="middle">${escapeHtml(String(l).slice(0, 3))}</text>`;
    }).join('');
    return `<svg width="${labels.length * (w + gap) - gap}" height="${height + 16}" viewBox="0 0 ${labels.length * (w + gap) - gap} ${height + 16}" class="mx-auto">${bars}</svg>`;
}
function weeklyTrend() {
    const days = [];
    for (let i = 6; i >= 0; i--) {
        const d = new Date(); d.setDate(d.getDate() - i);
        const iso = d.toISOString().split('T')[0];
        const total = AppState.sales.filter(s => s.date === iso).reduce((a, s) => a + saleEffective(s).income, 0);
        days.push({ iso, label: ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'][d.getDay()], total });
    }
    return days;
}
function monthlyComparison() {
    const out = [];
    for (let i = 5; i >= 0; i--) {
        const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i);
        const prefix = d.toISOString().slice(0, 7);
        const months = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
        const total = AppState.sales.filter(s => s.date.startsWith(prefix)).reduce((a, s) => a + saleEffective(s).income, 0);
        out.push({ label: months[d.getMonth()], total });
    }
    return out;
}
function lowRotationProducts(limit = 5) {
    return AppState.inventory.filter(i => i.quantity > 0).map(i => {
        const sold = AppState.sales.filter(s => s.code === i.code).reduce((a, s) => a + (s.quantity - (s.refundedQty || 0)), 0);
        return { ...i, sold, rotation: i.quantity > 0 ? sold / i.quantity : 0 };
    }).sort((a, b) => a.rotation - b.rotation).slice(0, limit);
}
function noMovementProducts() {
    const codes = new Set(AppState.sales.map(s => s.code));
    return AppState.inventory.filter(i => !codes.has(i.code));
}
function renderAnalytics() {
    // Semanal
    const wk = weeklyTrend();
    const wkChart = $('analytics-weekly');
    if (wkChart) wkChart.innerHTML = svgBars(wk.map(d => d.label), wk.map(d => d.total), '#06b6d4');
    // Mensual
    const mo = monthlyComparison();
    const moChart = $('analytics-monthly');
    if (moChart) moChart.innerHTML = svgBars(mo.map(d => d.label), mo.map(d => d.total), '#8b5cf6');
    // Ingresos por categoría (mes)
    const prefix = todayISO().slice(0, 7);
    const catMap = {};
    AppState.sales.filter(s => s.date.startsWith(prefix)).forEach(s => { catMap[s.category] = (catMap[s.category] || 0) + saleEffective(s).income; });
    const catChart = $('analytics-categories');
    if (catChart) catChart.innerHTML = Object.keys(catMap).length ? svgBars(Object.keys(catMap), Object.values(catMap), '#10b981') : '<p class="text-xs text-gray-500 text-center py-3">Sin ventas este mes</p>';
    // Menor stock
    const low = Core.getModule('inventory').lowStock().sort((a, b) => a.quantity - b.quantity).slice(0, 5);
    const lowEl = $('report-low-stock');
    if (lowEl) lowEl.innerHTML = low.length ? low.map(i => `<div class="flex justify-between text-xs py-1 border-b border-white/5"><span class="font-mono text-gray-300">[${escapeHtml(i.code)}]</span><span class="${i.quantity === 0 ? 'text-red-400' : 'text-amber-400'} font-bold">${i.quantity} u.</span></div>`).join('') : '<p class="text-xs text-gray-500 text-center py-3">Todo en stock saludable</p>';
    // Más vendidos
    const top = Core.getModule('reports').topProducts(5);
    const topEl = $('report-top');
    if (topEl) topEl.innerHTML = top.length ? top.map(([code, qty], i) => `<div class="flex justify-between text-xs py-1 border-b border-white/5"><span class="font-mono text-violet-400">#${i + 1} ${escapeHtml(code)}</span><span class="text-gray-300">${qty} u.</span></div>`).join('') : '<p class="text-xs text-gray-500 text-center py-3">Sin datos</p>';
    // Menor rotación
    const lowRot = lowRotationProducts(5);
    const rotEl = $('report-low-rotation');
    if (rotEl) rotEl.innerHTML = lowRot.length ? lowRot.map(i => `<div class="flex justify-between text-xs py-1 border-b border-white/5"><span class="font-mono text-gray-300">[${escapeHtml(i.code)}]</span><span class="text-amber-400 font-bold">${i.rotation.toFixed(2)}</span></div>`).join('') : '<p class="text-xs text-gray-500 text-center py-3">Sin productos</p>';
    // Sin movimiento
    const noMov = noMovementProducts();
    const noMovEl = $('report-no-movement');
    if (noMovEl) noMovEl.innerHTML = noMov.length ? noMov.map(i => `<div class="flex justify-between text-xs py-1 border-b border-white/5"><span class="font-mono text-gray-300">[${escapeHtml(i.code)}]</span><span class="text-gray-500">${i.quantity} u.</span></div>`).join('') : '<p class="text-xs text-gray-500 text-center py-3">Todos los productos se han movido</p>';
    // Resumen G/P
    const today = saleEffective.series ? null : dailySummary();
    const pf = Core.getModule('sales').profit(AppState.sales.filter(s => s.date.startsWith(todayISO().slice(0, 7))));
    const utilEl = $('report-util');
    if (utilEl) utilEl.innerHTML = `<div class="grid grid-cols-2 gap-2 text-xs">
        <div class="bg-white/5 p-3 rounded-xl"><span class="text-gray-400 block">Utilidad hoy</span><span class="font-bold text-emerald-400">${fmtMoney(dailySummary().profit)}</span></div>
        <div class="bg-white/5 p-3 rounded-xl"><span class="text-gray-400 block">Utilidad mes</span><span class="font-bold text-emerald-400">${fmtMoney(pf.profit)}</span></div>
        <div class="bg-white/5 p-3 rounded-xl"><span class="text-gray-400 block">Inversión stock</span><span class="font-bold text-cyan-400">${fmtMoney(AppState.inventory.reduce((a, i) => a + i.quantity * i.cost, 0))}</span></div>
        <div class="bg-white/5 p-3 rounded-xl"><span class="text-gray-400 block">Clientes</span><span class="font-bold text-pink-400">${AppState.customers.length}</span></div>
    </div>`;
}
function renderReportsTab() {
    renderAnalytics();
    const list = $('reports-list');
    if (!list) return;
    const prefix = todayISO().slice(0, 7);
    const month = AppState.sales.filter(s => s.date.startsWith(prefix));
    const pf = Core.getModule('sales').profit(month);
    // Por categoría
    const byCat = {};
    month.forEach(s => { const e = saleEffective(s); byCat[s.category] = (byCat[s.category] || { qty: 0, income: 0, profit: 0 }); byCat[s.category].qty += e.qty; byCat[s.category].income += e.income; byCat[s.category].profit += e.income - e.cost; });
    // Por proveedor
    const bySup = {};
    AppState.inventory.forEach(i => { if (i.supplierId) bySup[i.supplierId] = (bySup[i.supplierId] || 0) + i.quantity * i.cost; });
    // Por empleado
    const byEmp = {};
    month.forEach(s => { byEmp[s.employee || 'Sin asignar'] = (byEmp[s.employee || 'Sin asignar'] || 0) + saleEffective(s).income; });
    // Clientes frecuentes
    const byCust = {};
    AppState.sales.filter(s => s.customerId).forEach(s => { byCust[s.customerId] = (byCust[s.customerId] || 0) + saleEffective(s).income; });
    const topCust = Object.entries(byCust).sort((a, b) => b[1] - a[1]).slice(0, 5);

    list.innerHTML = `
        <div class="glass-card p-4 rounded-2xl space-y-2 border border-white/10">
            <h3 class="text-xs font-semibold text-gray-300">Ganancias y Pérdidas (mes)</h3>
            <div class="grid grid-cols-2 gap-2 text-xs">
                <div><span class="text-gray-400 block">Ingresos</span><span class="font-mono text-emerald-400">${fmtMoney(pf.income)}</span></div>
                <div><span class="text-gray-400 block">Costo</span><span class="font-mono text-gray-300">${fmtMoney(pf.cost)}</span></div>
                <div><span class="text-gray-400 block">Utilidad neta</span><span class="font-mono font-bold text-white">${fmtMoney(pf.profit)}</span></div>
                <div><span class="text-gray-400 block">Margen</span><span class="font-mono text-violet-400">${pf.income > 0 ? ((pf.profit / pf.income) * 100).toFixed(1) : 0}%</span></div>
            </div>
        </div>
        <div class="glass-card p-4 rounded-2xl space-y-2 border border-white/10">
            <h3 class="text-xs font-semibold text-gray-300">Por Categoría (mes)</h3>
            ${Object.entries(byCat).map(([c, v]) => `<div class="flex justify-between text-xs py-1"><span class="text-gray-300">${escapeHtml(c)}</span><span class="font-mono text-white">${v.qty} u · ${fmtMoney(v.profit)}</span></div>`).join('') || '<p class="text-xs text-gray-500">Sin datos</p>'}
        </div>
        <div class="glass-card p-4 rounded-2xl space-y-2 border border-white/10">
            <h3 class="text-xs font-semibold text-gray-300">Inversión por Proveedor</h3>
            ${Object.entries(bySup).map(([id, v]) => `<div class="flex justify-between text-xs py-1"><span class="text-gray-300">${escapeHtml((AppState.suppliers.find(s => s.id === id) || {}).name || '—')}</span><span class="font-mono text-white">${fmtMoney(v)}</span></div>`).join('') || '<p class="text-xs text-gray-500">Sin proveedores</p>'}
        </div>
        <div class="glass-card p-4 rounded-2xl space-y-2 border border-white/10">
            <h3 class="text-xs font-semibold text-gray-300">Ventas por Empleado (mes)</h3>
            ${Object.entries(byEmp).map(([e, v]) => `<div class="flex justify-between text-xs py-1"><span class="text-gray-300">${escapeHtml(e)}</span><span class="font-mono text-white">${fmtMoney(v)}</span></div>`).join('')}
        </div>
        <div class="glass-card p-4 rounded-2xl space-y-2 border border-white/10">
            <h3 class="text-xs font-semibold text-gray-300">Clientes Frecuentes</h3>
            ${topCust.map(([id, v], i) => `<div class="flex justify-between text-xs py-1"><span class="text-gray-300">#${i + 1} ${escapeHtml((AppState.customers.find(c => c.id === id) || {}).name || '—')}</span><span class="font-mono text-pink-400">${fmtMoney(v)}</span></div>`).join('') || '<p class="text-xs text-gray-500">Sin datos</p>'}
        </div>`;
}
function exportReportCSV() {
    const prefix = todayISO().slice(0, 7);
    const month = AppState.sales.filter(s => s.date.startsWith(prefix));
    const byCat = {};
    month.forEach(s => { const e = saleEffective(s); byCat[s.category] = (byCat[s.category] || 0) + e.income; });
    const rows = Object.entries(byCat).map(([c, v]) => [c, v.toFixed(2)].map(csvEscape).join(','));
    downloadFile(`reporte_${todayISO()}.csv`, '\uFEFFCategoria,Ingresos\n' + rows.join('\n'), 'text/csv');
    addToHistory('REPORTE', 'Reporte exportado a CSV');
    showToast('Reporte exportado a CSV', '📤');
}
function printReport() {
    window.print();
}

// ═══════════════════════════════════════════════════════════
// 12K. ASISTENTE IA (49, 50, 51)
//   Motor local de lenguaje natural sobre datos reales. Si hay una
//   API key configurada (OpenAI-compatible), delega en el modelo.
// ═══════════════════════════════════════════════════════════
const AIAgent = {
    tools: {
        inventario() { return AppState.inventory.length + ' pacas; stock total ' + AppState.inventory.reduce((a, i) => a + i.quantity, 0) + ' u.; valor ' + fmtMoney(AppState.inventory.reduce((a, i) => a + i.quantity * i.price, 0)); },
        ventasHoy() { const d = dailySummary(); return d.count + ' ventas por ' + fmtMoney(d.income) + ' (utilidad ' + fmtMoney(d.profit) + ')'; },
        ventasMes() { const pf = Core.getModule('sales').profit(AppState.sales.filter(s => s.date.startsWith(todayISO().slice(0, 7)))); return fmtMoney(pf.income) + ' ingresos, ' + fmtMoney(pf.profit) + ' utilidad este mes'; },
        masVendidos() { const t = Core.getModule('reports').topProducts(3); return t.map(([c, q]) => c + ' (' + q + ' u)').join(', ') || 'sin datos'; },
        stockBajo() { const l = Core.getModule('inventory').lowStock(); return l.length ? l.map(i => i.code + ' (' + i.quantity + ')').join(', ') : 'ninguno'; },
        clientes() { return AppState.customers.length + ' clientes; deuda total ' + fmtMoney(AppState.customers.reduce((a, c) => a + (c.balance || 0), 0)); },
        inversion() { return fmtMoney(AppState.inventory.reduce((a, i) => a + i.quantity * i.cost, 0)); }
    },
    answerLocal(q) {
        const s = q.toLowerCase();
        if (/(ventas|ingresos).*(hoy|dia|diaria)/.test(s)) return 'Hoy: ' + this.tools.ventasHoy() + '.';
        if (/(ventas|ingresos|utilidad).*(mes|mensual)/.test(s)) return this.tools.ventasMes() + '.';
        if (/(producto|mas vendido|top)/.test(s)) return 'Los más vendidos: ' + this.tools.masVendidos() + '.';
        if (/(stock|inventario|existencias|bajo)/.test(s)) return 'Inventario: ' + this.tools.inventario() + '. Stock bajo: ' + this.tools.stockBajo() + '.';
        if (/(cliente|deuda|deben)/.test(s)) return this.tools.clientes() + '.';
        if (/(inversion|capital|invertido)/.test(s)) return 'Inversión en inventario: ' + this.tools.inversion() + '.';
        if (/(categoria|category)/.test(s)) {
            const prefix = todayISO().slice(0, 7);
            const m = {};
            AppState.sales.filter(x => x.date.startsWith(prefix)).forEach(x => { m[x.category] = (m[x.category] || 0) + saleEffective(x).income; });
            return Object.entries(m).map(([c, v]) => c + ': ' + fmtMoney(v)).join(', ') || 'Sin ventas este mes.';
        }
        return 'Puedo responder sobre: ventas de hoy/mes, más vendidos, stock bajo, inventario, clientes, deudas, inversión e ingresos por categoría.';
    },
    async ask(q) {
        try { const remote = await ServerAPI.askAI(q); if (remote?.answer) return remote.answer; } catch (e) {}
        return this.answerLocal(q);
    }
};
function openAIAssistant() {
    $('ai-output').innerHTML = '<p class="text-gray-500 text-center py-4 text-xs">Haz una pregunta sobre tu negocio...</p>';
    $('ai-input').value = '';
    openModal('modal-ai');
}
async function askAI() {
    const q = $('ai-input').value.trim();
    if (!q) return;
    const out = $('ai-output');
    out.innerHTML = `<div class="flex gap-2 items-start"><span>🤖</span><div class="bg-white/5 p-3 rounded-xl text-xs text-gray-300">${escapeHtml(q)}</div></div><div class="flex gap-2 items-start mt-2"><span>🧠</span><div class="bg-violet-600/10 border border-violet-500/20 p-3 rounded-xl text-xs text-gray-200 whitespace-pre-wrap"><span class="inline-block animate-pulse">Pensando...</span></div></div>`;
    const answer = await AIAgent.ask(q);
    out.innerHTML = `<div class="flex gap-2 items-start"><span>🤖</span><div class="bg-white/5 p-3 rounded-xl text-xs text-gray-300">${escapeHtml(q)}</div></div><div class="flex gap-2 items-start mt-2"><span>🧠</span><div class="bg-violet-600/10 border border-violet-500/20 p-3 rounded-xl text-xs text-gray-200 whitespace-pre-wrap">${escapeHtml(answer)}</div></div>`;
    addToHistory('IA', 'Consulta al asistente: ' + q);
}

// ═══════════════════════════════════════════════════════════
// 12L. ATAJOS DE TECLADO (47) y BACKUPS (53-54)
// ═══════════════════════════════════════════════════════════
function setupShortcuts() {
    document.addEventListener('keydown', (e) => {
        const anyModalOpen = Array.from(document.querySelectorAll('.fixed.inset-0')).some(m => !m.classList.contains('hidden'));
        if (anyModalOpen) return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); switchTab('inventory'); openCreatePaca(); }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); switchTab('sales'); }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === '1') { switchTab('dashboard'); }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') { e.preventDefault(); switchTab('reports'); }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); openAIAssistant(); }
    });
}
function setupAutoBackup(){ /* Los respaldos son gestionados por el servidor. */ }
async function syncAcrossTabs(){ try{const ok=await ServerAPI.bootstrap();if(ok){renderAll();showToast('Estado actualizado desde servidor','🔄');}}catch(e){} }

// ═══════════════════════════════════════════════════════════
// 13. RENDERIZADO GENERAL Y UI
// ═══════════════════════════════════════════════════════════
function renderAll() {
    renderDashboard();
    renderInventory();
    renderSales();
    renderCustomers();
    renderSuppliers();
    renderLayaways();
    renderPromotions();
    renderReportsTab();
    renderConfig();
    renderNotifications();
    renderCheckoutCustomers();
    renderCustomerOptions();
}

function renderDashboard() {
    const now = new Date();
    const hour = now.getHours();
    let greet = 'Buenas tardes,';
    if(hour < 12) greet = 'Buenos días,';
    else if(hour >= 19) greet = 'Buenas noches,';
    
    const greetingEl = $('greeting-text');
    if(greetingEl) greetingEl.textContent = greet;

    // Métricas del Mes Actual
    const currentMonthPrefix = todayISO().slice(0, 7);
    const monthSales = AppState.sales.filter(s => s.date.startsWith(currentMonthPrefix));

    let netIncome = 0;
    let netCost = 0;
    monthSales.forEach(s => {
        const effQty = s.quantity - (s.refundedQty || 0);
        const ratio = s.quantity > 0 ? (effQty / s.quantity) : 0;
        netIncome += (s.total * ratio);
        netCost += (s.costSnapshot * ratio);
    });

    const netProfit = netIncome - netCost;
    const marginPct = netIncome > 0 ? ((netProfit / netIncome) * 100).toFixed(1) : 0;

    if($('dash-ingresos')) $('dash-ingresos').textContent = `$${netIncome.toFixed(2)}`;
    if($('dash-ventas-count')) $('dash-ventas-count').textContent = `${monthSales.length} ventas este mes`;
    if($('dash-margen')) $('dash-margen').textContent = `$${netProfit.toFixed(2)}`;
    if($('dash-margen-pct')) $('dash-margen-pct').textContent = `${marginPct}% margen`;

    // Secundarias
    const totalTransactions = monthSales.reduce((acc, s) => acc + (s.quantity - (s.refundedQty || 0)), 0);
    const ticketAvg = totalTransactions > 0 ? (netIncome / totalTransactions) : 0;
    if($('dash-ticket-avg')) $('dash-ticket-avg').textContent = `$${ticketAvg.toFixed(2)}`;

    let stockValue = 0;
    let totalInvestment = 0;
    AppState.inventory.forEach(i => {
        stockValue += (i.quantity * i.price);
        totalInvestment += (i.quantity * i.cost);
    });

    if($('dash-stock-value')) $('dash-stock-value').textContent = `$${stockValue.toFixed(2)}`;
    if($('dash-investment')) $('dash-investment').textContent = `$${totalInvestment.toFixed(2)}`;
    if($('dash-pacas-count')) $('dash-pacas-count').textContent = AppState.inventory.length;
    if($('dash-total-sales')) $('dash-total-sales').textContent = AppState.sales.length;

    // Alertas de Stock Bajo
    const lowStockItems = AppState.inventory.filter(i => i.quantity <= (i.stockAlert !== undefined ? i.stockAlert : AppState.stockAlertThreshold));
    const alertsContainer = $('dash-stock-alerts');
    const alertsList = $('dash-stock-alerts-list');
    if(alertsContainer && alertsList) {
        if(lowStockItems.length > 0) {
            alertsContainer.classList.remove('hidden');
            alertsList.innerHTML = lowStockItems.map(i => `
                <div class="flex justify-between items-center text-xs text-red-300 bg-red-500/10 px-3 py-1.5 rounded-xl border border-red-500/20">
                        <span class="font-mono font-bold">[${escapeHtml(i.code)}] ${escapeHtml(i.category)}</span>
                        <span class="font-bold">Stock: ${i.quantity}</span>
                    </div>
            `).join('');
        } else {
            alertsContainer.classList.add('hidden');
        }
    }

    // Ventas por categoría (Mes actual)
    const catStatsContainer = $('dash-category-stats');
    if(catStatsContainer) {
        const catMap = {};
        monthSales.forEach(s => {
            const effQty = s.quantity - (s.refundedQty || 0);
            const effTotal = s.total * (s.quantity > 0 ? effQty / s.quantity : 0);
            catMap[s.category] = (catMap[s.category] || 0) + effTotal;
        });

        const catEntries = Object.entries(catMap);
        if(catEntries.length > 0) {
            catStatsContainer.innerHTML = catEntries.map(([cat, total]) => `
                <div class="space-y-1">
                    <div class="flex justify-between text-xs">
                        <span class="text-gray-300">${escapeHtml(cat)}</span>
                        <span class="font-mono text-white font-semibold">$${total.toFixed(2)}</span>
                    </div>
                </div>
            `).join('');
        } else {
            catStatsContainer.innerHTML = `<p class="text-xs text-gray-500 text-center py-2">Sin ventas este mes</p>`;
        }
    }

    // Top Productos
    const topProdContainer = $('dash-top-products');
    if(topProdContainer) {
        const prodMap = {};
        AppState.sales.forEach(s => {
            const effQty = s.quantity - (s.refundedQty || 0);
            if(effQty > 0) {
                prodMap[s.code] = (prodMap[s.code] || 0) + effQty;
            }
        });
        const topArr = Object.entries(prodMap).sort((a,b) => b[1] - a[1]).slice(0, 3);
        if(topArr.length > 0) {
            topProdContainer.innerHTML = topArr.map(([code, qty], idx) => `
                <div class="flex justify-between items-center text-xs bg-white/5 px-3 py-2 rounded-xl">
                        <span class="font-mono font-bold text-violet-400">#${idx+1} — ${escapeHtml(code)}</span>
                    <span class="text-gray-300 font-semibold">${qty} unidades vendidas</span>
                </div>
            `).join('');
        } else {
            topProdContainer.innerHTML = `<p class="text-xs text-gray-500 text-center py-2">Sin datos suficientes</p>`;
        }
    }

    // Actividad Reciente
    const actContainer = $('dash-recent-activity');
    if(actContainer) {
        if(AppState.history.length > 0) {
            actContainer.innerHTML = AppState.history.slice(0, 3).map(h => `
                <div class="flex justify-between items-center text-xs py-1.5 border-b border-white/5">
                    <span class="text-gray-300"><b>${h.action}:</b> ${h.details}</span>
                    <span class="text-[10px] text-gray-500">${h.time}</span>
                </div>
            `).join('');
        } else {
            actContainer.innerHTML = `<p class="text-xs text-gray-500 text-center">Sin actividad reciente</p>`;
        }
    }
}

function renderInventory() {
    const list = $('inventory-list');
    const search = $('inv-search');
    const subtitle = $('inv-count-subtitle');
    const filtersContainer = $('inv-category-filters');
    if(!list) return;

    if(filtersContainer) {
        filtersContainer.innerHTML = `
            <button data-cat="Todas" class="category-filter-btn px-3.5 py-1.5 rounded-full ${AppState.selectedCategory === 'Todas' ? 'bg-violet-600 text-white' : 'bg-white/5 text-gray-400 border border-white/10'} font-medium whitespace-nowrap transition">Todas</button>
        ` + AppState.categories.map(c => `
            <button data-cat="${escapeHtml(c)}" class="category-filter-btn px-3.5 py-1.5 rounded-full ${AppState.selectedCategory === c ? 'bg-violet-600 text-white' : 'bg-white/5 text-gray-400 border border-white/10'} font-medium whitespace-nowrap transition">${escapeHtml(c)}</button>
        `).join('');

        // attach listeners
        filtersContainer.querySelectorAll('button[data-cat]').forEach(btn => {
            btn.addEventListener('click', () => setFilterCategory(btn.dataset.cat));
        });
    }

    const query = search ? search.value.toLowerCase() : '';
    const filtered = AppState.inventory.filter(i => {
        const matchesCat = AppState.selectedCategory === 'Todas' || i.category === AppState.selectedCategory;
        const haystack = (i.code + ' ' + (i.productName || '') + ' ' + i.category + ' ' + i.branch + ' ' + (i.barcode || '')).toLowerCase();
        const matchesQuery = !query || haystack.includes(query);
        return matchesCat && matchesQuery;
    });

    if(subtitle) subtitle.textContent = `${AppState.inventory.length} pacas registradas`;

    if(filtered.length === 0) {
        list.innerHTML = `
            <div class="glass-card p-8 rounded-2xl text-center space-y-2">
                <div class="w-12 h-12 mx-auto rounded-full bg-white/5 flex items-center justify-center text-gray-400 text-xl">📦</div>
                <p class="text-sm font-medium text-gray-300">No se encontraron pacas</p>
                <p class="text-xs text-gray-500">Intenta con otra búsqueda o categoría</p>
            </div>
        `;
        return;
    }

    const qualityStars = ['', '⭐', '⭐⭐', '⭐⭐⭐', '⭐⭐⭐⭐', '⭐⭐⭐⭐⭐'];

    list.innerHTML = filtered.map(i => {
        const isLow = i.quantity <= (i.stockAlert !== undefined ? i.stockAlert : AppState.stockAlertThreshold);
        const supplier = AppState.suppliers.find(s => s.id === i.supplierId);
        return `
            <div class="glass-card p-4 rounded-2xl space-y-2 border ${isLow ? 'border-red-500/30 bg-red-500/5' : 'border-white/10'}">
                <div class="flex justify-between items-start">
                    <div>
                        <div class="flex items-center gap-2">
                            <span class="font-mono font-bold text-white text-sm">${escapeHtml(i.code)}</span>
                            ${i.productName ? `<div class="text-sm text-gray-200">${escapeHtml(i.productName)}</div>` : `<span class="px-2 py-0.5 rounded-md bg-violet-600/20 text-violet-300 text-[10px] font-semibold">${escapeHtml(i.category)}</span>`}
                            <span class="px-2 py-0.5 rounded-md bg-emerald-600/20 text-emerald-300 text-[10px] font-semibold">${escapeHtml(i.branch)}</span>
                            ${i.quantity === 0 ? '<span class="px-2 py-0.5 rounded-md bg-red-600/20 text-red-300 text-[10px] font-semibold">Agotado</span>' : ''}
                        </div>
                        <p class="text-[11px] text-gray-400 mt-0.5">Calidad: ${qualityStars[i.quality] || '⭐'}${supplier ? ' · ' + escapeHtml(supplier.name) : ''}</p>
                    </div>
                    <div class="flex gap-1">
                        <button data-paca-id="${i.id}" data-action="sell" class="p-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs">🛒</button>
                        <button data-paca-id="${i.id}" data-action="restock" class="p-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 text-xs">📦</button>
                        <button data-paca-id="${i.id}" data-action="layaway" class="p-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 text-xs">📌</button>
                        <button data-paca-id="${i.id}" data-action="edit" class="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-gray-300 text-xs">✏️</button>
                        <button data-paca-id="${i.id}" data-action="delete" class="p-2 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-400 text-xs">🗑️</button>
                    </div>
                </div>
                <div class="grid grid-cols-3 gap-2 pt-1 border-t border-white/5 text-xs">
                    <div>
                        <span class="text-[10px] text-gray-500 block">Stock Actual</span>
                        <span class="font-mono font-bold ${isLow ? 'text-red-400' : 'text-cyan-400'}">${i.quantity} u.</span>
                    </div>
                    <div>
                        <span class="text-[10px] text-gray-500 block">Costo Paca</span>
                        <span class="font-mono text-gray-300">$${i.cost.toFixed(2)}</span>
                    </div>
                    <div>
                        <span class="text-[10px] text-gray-500 block">Precio Venta</span>
                        <span class="font-mono font-bold text-emerald-400">$${i.price.toFixed(2)}</span>
                    </div>
                </div>
            </div>
        `;
    }).join('');

    // attach edit/delete/sell/restock/layaway listeners
    list.querySelectorAll('button[data-paca-id]').forEach(btn => {
        const id = parseInt(btn.dataset.pacaId);
        const act = btn.dataset.action;
        if(act === 'edit') btn.addEventListener('click', () => openEditPaca(id));
        if(act === 'delete') btn.addEventListener('click', () => handleDeletePaca(id));
        if(act === 'sell') btn.addEventListener('click', () => { addToCart(id); openQuickSale(); });
        if(act === 'restock') btn.addEventListener('click', () => openRestockModal(id));
        if(act === 'layaway') btn.addEventListener('click', () => openLayawayModal(id));
    });
}

function renderSales() {
    const list = $('sales-list');
    const search = $('sales-search');
    const subtitle = $('sales-count-subtitle');
    const branchContainer = $('sales-branch-filters');
    if(!list) return;

    if(branchContainer) {
        branchContainer.innerHTML = `
            <button data-branch="Todos" class="branch-filter-btn px-3 py-1.5 rounded-full ${AppState.selectedBranch === 'Todos' ? 'bg-emerald-600 text-white' : 'bg-white/5 text-gray-400'} font-medium transition whitespace-nowrap">Todos</button>
        ` + AppState.branches.map(b => `
            <button data-branch="${escapeHtml(b)}" class="branch-filter-btn px-3 py-1.5 rounded-full ${AppState.selectedBranch === b ? 'bg-emerald-600 text-white' : 'bg-white/5 text-gray-400'} font-medium transition whitespace-nowrap">${escapeHtml(b)}</button>
        `).join('');

        branchContainer.querySelectorAll('button[data-branch]').forEach(btn => {
            btn.addEventListener('click', () => setSalesBranch(btn.dataset.branch));
        });
    }

    const query = search ? search.value.toLowerCase() : '';
    const dateFrom = $('sales-date-from') ? $('sales-date-from').value : '';
    const dateTo = $('sales-date-to') ? $('sales-date-to').value : '';

    const filtered = AppState.sales.filter(s => {
        const matchesBranch = AppState.selectedBranch === 'Todos' || s.branch === AppState.selectedBranch;
        const matchesQuery = s.code.toLowerCase().includes(query) || s.category.toLowerCase().includes(query) || s.paymentMethod.toLowerCase().includes(query);
        const matchesDateFrom = !dateFrom || s.date >= dateFrom;
        const matchesDateTo = !dateTo || s.date <= dateTo;
        return matchesBranch && matchesQuery && matchesDateFrom && matchesDateTo;
    });

    if(subtitle) subtitle.textContent = `${AppState.sales.length} registros totales`;

    // Totales hoy y mes
    const todayStr = todayISO();
    const monthStr = todayStr.slice(0, 7);
    let todayAmount = 0;
    let todayCount = 0;
    let monthAmount = 0;

    AppState.sales.forEach(s => {
        const effQty = s.quantity - (s.refundedQty || 0);
        const effTotal = s.total * (s.quantity > 0 ? effQty / s.quantity : 0);
        if(s.date === todayStr) {
            todayAmount += effTotal;
            todayCount += effQty;
        }
        if(s.date.startsWith(monthStr)) {
            monthAmount += effTotal;
        }
    });

    if($('sales-today-amount')) $('sales-today-amount').textContent = `$${todayAmount.toFixed(2)}`;
    if($('sales-month-amount')) $('sales-month-amount').textContent = `$${monthAmount.toFixed(2)}`;
    if($('sales-today-count')) $('sales-today-count').textContent = todayCount;

    if(filtered.length === 0) {
        list.innerHTML = `
            <div class="glass-card p-8 rounded-2xl text-center space-y-2">
                <div class="w-12 h-12 mx-auto rounded-full bg-white/5 flex items-center justify-center text-gray-400 text-xl">🛒</div>
                <p class="text-sm font-medium text-gray-300">No se encontraron ventas</p>
                <p class="text-xs text-gray-500">Prueba ajustando los filtros de fecha o búsqueda</p>
            </div>
        `;
        return;
    }

    list.innerHTML = filtered.map(s => {
        const isFullyRefunded = s.refundedQty && s.refundedQty >= s.quantity;
        const isPartiallyRefunded = s.refundedQty && s.refundedQty > 0 && !isFullyRefunded;

        return `
            <div class="glass-card p-4 rounded-2xl space-y-2 border ${isFullyRefunded ? 'border-amber-500/30 bg-amber-500/5 opacity-75' : 'border-white/10'}">
                <div class="flex justify-between items-start">
                    <div>
                        <div class="flex items-center gap-2">
                            <span class="font-mono font-bold text-white text-sm">[${escapeHtml(s.code)}]</span>
                            <span class="text-xs text-gray-300">${escapeHtml(s.category)}</span>
                            <span class="px-2 py-0.5 rounded-md bg-emerald-600/20 text-emerald-300 text-[10px] font-semibold">${escapeHtml(s.branch)}</span>
                            ${s.credit && s.remaining > 0 ? '<span class="px-2 py-0.5 rounded-md bg-red-500/20 text-red-300 text-[10px] font-semibold">Crédito</span>' : ''}
                            ${s.discount ? '<span class="px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-300 text-[10px] font-semibold">-Descuento</span>' : ''}
                        </div>
                        <p class="text-[10px] text-gray-500 mt-0.5">${s.date} ${s.time} · Pago: ${escapeHtml(s.paymentMethod)}${s.employee ? ' · ' + escapeHtml(s.employee) : ''}</p>
                    </div>
                    <div class="text-right">
                        <span class="font-mono font-bold text-emerald-400 text-sm">$${s.total.toFixed(2)}</span>
                        <p class="text-[10px] text-gray-400">${s.quantity} u. ${isFullyRefunded ? '(Devuelto)' : isPartiallyRefunded ? `(${s.refundedQty} devueltas)` : ''}</p>
                        ${s.credit && s.remaining > 0 ? `<p class="text-[10px] text-red-400 font-semibold">Debe ${fmtMoney(s.remaining)}</p>` : ''}
                    </div>
                </div>
                <div class="flex justify-end gap-2 pt-2 border-t border-white/5">
                    <button data-sale-detail="${s.id}" class="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-gray-300 border border-white/10 text-xs font-medium transition">Detalle</button>
                    ${!isFullyRefunded ? `
                            <button data-sale-id="${s.id}" class="btn-refund px-3 py-1.5 rounded-xl bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 border border-amber-500/30 text-xs font-medium transition">
                                Devolución ↩️
                            </button>
                        ` : ''}
                </div>
            </div>
        `;
    }).join('');

    // attach refund listeners
    list.querySelectorAll('.btn-refund').forEach(btn => {
        const id = parseInt(btn.dataset.saleId);
        btn.addEventListener('click', () => openRefundModal(id));
    });
    list.querySelectorAll('button[data-sale-detail]').forEach(btn => {
        const id = parseInt(btn.dataset.saleDetail);
        btn.addEventListener('click', () => openSaleDetail(id));
    });
}

function openSaleDetail(saleId) {
    const s = AppState.sales.find(x => x.id === saleId);
    if (!s) return;
    const customer = s.customerId ? AppState.customers.find(c => c.id === s.customerId) : null;
    $('sale-detail-body').innerHTML = `
        <div class="space-y-1.5 text-xs">
            <div class="flex justify-between"><span class="text-gray-400">Código</span><span class="font-mono text-white">[${escapeHtml(s.code)}] ${escapeHtml(s.productName || s.category)}</span></div>
            <div class="flex justify-between"><span class="text-gray-400">Cantidad</span><span class="text-white">${s.quantity} u.</span></div>
            <div class="flex justify-between"><span class="text-gray-400">Fecha</span><span class="text-white">${s.date} ${s.time}</span></div>
            <div class="flex justify-between"><span class="text-gray-400">Sucursal</span><span class="text-white">${escapeHtml(s.branch)}</span></div>
            <div class="flex justify-between"><span class="text-gray-400">Empleado</span><span class="text-white">${escapeHtml(s.employee || '—')}</span></div>
            <div class="flex justify-between"><span class="text-gray-400">Cliente</span><span class="text-white">${customer ? escapeHtml(customer.name) : 'Mostrador'}</span></div>
            <div class="flex justify-between"><span class="text-gray-400">Pago</span><span class="text-white">${escapeHtml(s.paymentMethod)}</span></div>
            ${s.discount ? `<div class="flex justify-between"><span class="text-gray-400">Descuento</span><span class="text-amber-400">-${fmtMoney(s.discount)}</span></div>` : ''}
            <div class="flex justify-between border-t border-white/10 pt-1.5"><span class="text-gray-400">Total</span><span class="font-bold text-emerald-400">${fmtMoney(s.total)}</span></div>
            ${s.credit ? `<div class="flex justify-between"><span class="text-gray-400">Pagado</span><span class="text-white">${fmtMoney(s.paidNow || 0)}</span></div><div class="flex justify-between"><span class="text-gray-400">Pendiente</span><span class="text-red-400 font-bold">${fmtMoney(s.remaining || 0)}</span></div>` : ''}
        </div>`;
    openModal('modal-sale-detail');
}

function renderConfig() {
    const thresholdInput = $('global-stock-threshold');
    if(thresholdInput) thresholdInput.value = AppState.stockAlertThreshold;

    const profileName = $('profile-name');
    if(profileName) profileName.value = AppState.user.name || '';
    const profileEmail = $('profile-email');
    if(profileEmail) profileEmail.value = AppState.user.email || '';
    const avatarUrl = $('profile-avatar-url');
    if(avatarUrl) avatarUrl.value = AppState.user.avatar || '';
    const accentSelect = $('theme-accent-select');
    if(accentSelect) accentSelect.value = AppState.themeAccent;
    const fontSelect = $('theme-font-select');
    if(fontSelect) fontSelect.value = AppState.themeFont;
    const textSizeSelect = $('theme-text-size-select');
    if(textSizeSelect) textSizeSelect.value = AppState.themeTextSize;
    const compactCheckbox = $('theme-compact-mode');
    if(compactCheckbox) compactCheckbox.checked = Boolean(AppState.compactMode);
    updateProfileHeader();
    updateProfileAvatarPreview();
    syncThemeButtons();

    const catList = $('config-categories-list');
    if(catList) {
        catList.innerHTML = AppState.categories.map(c => `
            <div class="flex items-center gap-2 bg-white/5 border border-white/10 px-3 py-1.5 rounded-xl text-xs">
                <span class="text-gray-200">${escapeHtml(c)}</span>
                <button data-cat="${escapeHtml(c)}" class="btn-delete-category text-red-400 hover:text-red-300">×</button>
            </div>
        `).join('');

        catList.querySelectorAll('.btn-delete-category').forEach(btn => {
            btn.addEventListener('click', () => deleteCategory(btn.dataset.cat));
        });
    }

    const branchList = $('config-branches-list');
    if(branchList) {
        branchList.innerHTML = AppState.branches.map(b => `
            <div class="flex items-center gap-2 bg-white/5 border border-white/10 px-3 py-1.5 rounded-xl text-xs">
                <span class="text-gray-200">${escapeHtml(b)}</span>
                <button data-branch="${escapeHtml(b)}" class="btn-delete-branch text-red-400 hover:text-red-300">×</button>
            </div>
        `).join('');

        branchList.querySelectorAll('.btn-delete-branch').forEach(btn => {
            btn.addEventListener('click', () => deleteBranch(btn.dataset.branch));
        });
    }

    const roleSelect = $('role-select');
    if (roleSelect) roleSelect.value = AppState.currentUserRole;
    const planSelect = $('plan-select');
    if (planSelect) planSelect.value = AppState.plan;
    const aiKeyInput = $('ai-key');
    if (aiKeyInput) aiKeyInput.value = AppState.aiKey;

    // Plugins
    const pluginList = $('plugins-list');
    if (pluginList) {
        const pluginDefs = [
            { name: 'local-ai', label: 'Asistente IA local (sin API)', desc: 'Responde consultas de negocio con los datos reales.' },
            { name: 'cloud-backup', label: 'Backup automático en la nube', desc: 'Requiere backend (Plan Pro). En free hace respaldo local.' },
            { name: 'pos-connector', label: 'Conectores POS', desc: 'Adaptadores para integrar con hardware/otros POS.' }
        ];
        pluginList.innerHTML = pluginDefs.map(p => {
            const pl = Core.getPlugin(p.name);
            const enabled = pl ? pl.enabled : true;
            return `<div class="flex items-center justify-between bg-white/5 border border-white/10 px-3 py-2 rounded-xl text-xs">
                <div class="min-w-0"><p class="text-gray-200 font-medium">${escapeHtml(p.label)}</p><p class="text-[10px] text-gray-500">${escapeHtml(p.desc)}</p></div>
                <label class="relative inline-flex items-center cursor-pointer shrink-0 ml-2"><input type="checkbox" data-plugin="${p.name}" ${enabled ? 'checked' : ''} class="sr-only peer"><div class="w-9 h-5 bg-gray-700 rounded-full peer peer-checked:bg-violet-600 transition"></div></label>
            </div>`;
        }).join('');
        pluginList.querySelectorAll('input[data-plugin]').forEach(chk => {
            chk.addEventListener('change', () => {
                Core.setPluginEnabled(chk.dataset.plugin, chk.checked);
                showToast(chk.checked ? 'Plugin activado' : 'Plugin desactivado', '🧩');
            });
        });
    }
}

function saveSecuritySettings(){
    const role=ServerAPI.role; AppState.currentUserRole=role; renderConfig(); applyRoleGating(); showToast(`Rol autorizado por servidor: ${role}`,'🔐');
}
function savePlanSettings(){ showToast('El plan se controla fuera del navegador. Esta pantalla es solo informativa.','ℹ️'); }
function saveAIKey(){ showToast('La clave de IA ya no se almacena en el dispositivo. Configúrala como OPENAI_API_KEY en el servidor.','🔐'); if($('ai-key')) $('ai-key').value=''; }

function renderHistory() {
    const list = $('history-list');
    if(!list) return;

    if(AppState.history.length === 0) {
        list.innerHTML = `<p class="text-gray-500 text-center py-4">Sin registros de auditoría.</p>`;
        return;
    }

    const icons = {
        'CREACIÓN': '📦',
        'EDICIÓN': '✏️',
        'ELIMINACIÓN': '🗑️',
        'VENTA': '💰',
        'DEVOLUCIÓN': '↩️',
        'CONFIG': '⚙️',
        'SEGURIDAD': '🔐',
        'EXPORTACIÓN': '📥',
        'IMPORTACIÓN': '📤'
    };

    list.innerHTML = AppState.history.map(h => `
        <div class="flex items-start gap-2.5 bg-white/5 p-3 rounded-xl border border-white/5">
            <span class="text-base mt-0.5">${icons[h.action] || '📋'}</span>
            <div class="flex-1 min-w-0">
                <div class="flex justify-between items-center">
                    <span class="font-bold text-violet-400">${escapeHtml(h.action)}</span>
                    <span class="text-[10px] text-gray-500">${escapeHtml(h.date)} ${escapeHtml(h.time)}</span>
                </div>
                <p class="text-gray-300 mt-0.5">${escapeHtml(h.details)}</p>
            </div>
        </div>
    `).join('');
}

function renderNotifications() {
    const list = $('notifications-list');
    if (!list) return;
    if (AppState.notifications.length === 0) {
        list.innerHTML = `<p class="text-xs text-gray-500 text-center py-6">Sin notificaciones.</p>`;
        return;
    }
    list.innerHTML = AppState.notifications.slice(0, 30).map(n => `
        <div class="flex items-start gap-2 bg-white/5 p-3 rounded-xl border border-white/10 ${n.read ? 'opacity-60' : ''}">
            <span class="text-base mt-0.5">${n.type === 'stock' ? '📦' : n.type === 'caja' ? '🧾' : n.type === 'venta' ? '💰' : '🔔'}</span>
            <div class="flex-1 min-w-0">
                <p class="text-xs text-gray-200">${escapeHtml(n.message)}</p>
                <p class="text-[10px] text-gray-500 mt-0.5">${n.date} ${n.time}</p>
            </div>
            ${!n.read ? `<span class="w-2 h-2 rounded-full bg-violet-500 mt-1"></span>` : ''}
        </div>
    `).join('');
}
function markNotificationsRead() {
    AppState.notifications.forEach(n => n.read = true);
    Core.DataStore.set('notifications', AppState.notifications);
    renderNotifications();
}
function clearNotifications() {
    if (!confirm('¿Borrar todas las notificaciones?')) return;
    AppState.notifications = [];
    Core.DataStore.set('notifications', AppState.notifications);
    renderNotifications();
}

// ── Escaneo de código de barras / QR (12) ──────────────────
function setupBarcodeScanner() {
    // Lectura por teclado (scanner USB): caracteres rápidos + Enter
    let buf = '', last = 0;
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && buf) {
            const code = buf.trim().toUpperCase();
            const found = AppState.inventory.find(i => (i.code === code) || (i.barcode === code));
            if (found) {
                e.preventDefault();
                const search = $('inv-search');
                if (search) { search.value = found.code; switchTab('inventory'); filterInventory(); showToast('Código encontrado: ' + found.code, '📷'); }
            }
            buf = '';
            return;
        }
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
            const now = Date.now();
            if (now - last < 50) buf += e.key; else buf = e.key;
            last = now;
        }
    });
}
async function scanBarcode() {
    if (!('BarcodeDetector' in window)) {
        showToast('Escáner de cámara no disponible; usa el lector USB', '📷');
        return;
    }
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        const video = document.createElement('video');
        video.srcObject = stream;
        video.setAttribute('playsinline', 'true');
        const scanModal = $('scan-box');
        scanModal.innerHTML = '';
        scanModal.appendChild(video);
        openModal('modal-scan');
        await video.play();
        const detector = new BarcodeDetector({ formats: ['qr_code', 'ean_13', 'ean_8', 'code_128', 'upc_a', 'code_39'] });
        const scan = setInterval(async () => {
            try {
                const codes = await detector.detect(video);
                if (codes.length > 0) {
                    clearInterval(scan);
                    stream.getTracks().forEach(t => t.stop());
                    const value = codes[0].rawValue;
                    const found = AppState.inventory.find(i => i.code === value || i.barcode === value);
                    closeModal('modal-scan');
                    if (found) { const s = $('inv-search'); if (s) s.value = found.code; switchTab('inventory'); filterInventory(); showToast('Escanear: ' + found.code, '📷'); }
                    else { showToast('Código no encontrado: ' + value, '⚠️'); }
                }
            } catch (e) { /* frame en blanco */ }
        }, 300);
        setTimeout(() => { if (scanModal.contains(video) && stream.active) { clearInterval(scan); stream.getTracks().forEach(t => t.stop()); closeModal('modal-scan'); } }, 20000);
    } catch (e) {
        showToast('No se pudo acceder a la cámara', '⚠️');
    }
}

function applyRoleGating() {
    const role = AppState.currentUserRole;
    const map = {
        inventory: 'inventory', sales: 'sales', customers: 'customers',
        suppliers: 'suppliers', layaways: 'sales', promotions: 'sales',
        reports: 'reports', cash: 'sales', settings: 'config'
    };
    Object.keys(map).forEach(mod => {
        const allowed = Core.Permissions.can(role, mod);
        const nav = $('nav-' + map[mod]);
        if (nav && mod === 'settings') { /* siempre visible configuración básica */ }
        if (nav && map[mod] === 'config' && !allowed) nav.classList.add('hidden');
    });
    // El botón de IA se oculta solo si el rol no tiene permiso de IA
    const aiBtn = $('btn-open-ai');
    if (aiBtn) aiBtn.classList.toggle('hidden', !Core.Permissions.can(role, 'ai'));
}

// ═══════════════════════════════════════════════════════════
// 14. MÓDULOS DEL NÚCLEO (módulos independientes)
//   Cada módulo accede a los datos SOLO vía Core.DataStore (API)
//   y se comunica con el resto vía Core.EventBus (eventos).
//   y se comunica con el resto vía Core.EventBus (eventos).
//   No tocan localStorage ni AppState directamente.
// ═══════════════════════════════════════════════════════════
function defineModules() {
    // ── Módulo Inventario ──────────────────────────────────
    Core.registerModule('inventory', {
        public: {
            all() { return Core.DataStore.get('inventory'); },
            lowStock() {
                const threshold = Core.DataStore.getSetting('pacas_stock_threshold', 5);
                return Core.DataStore.get('inventory').filter(i =>
                    i.quantity <= (i.stockAlert !== undefined ? i.stockAlert : threshold));
            },
            byCode(code) {
                const c = String(code).toLowerCase();
                return Core.DataStore.get('inventory').filter(i =>
                    i.code.toLowerCase() === c || (i.productName || '').toLowerCase() === c);
            },
            byCategory(cat) {
                return Core.DataStore.get('inventory').filter(i => i.category === cat);
            },
            count() { return Core.DataStore.get('inventory').length; }
        }
    });

    // ── Módulo Ventas ──────────────────────────────────────
    Core.registerModule('sales', {
        public: {
            all() { return Core.DataStore.get('sales'); },
            byDate(date) { return Core.DataStore.get('sales').filter(s => s.date === date); },
            byMonth(prefix) { return Core.DataStore.get('sales').filter(s => s.date.startsWith(prefix)); },
            profit(sales) {
                const list = sales || Core.DataStore.get('sales');
                let income = 0, cost = 0;
                list.forEach(s => {
                    const ratio = s.quantity > 0 ? ((s.quantity - (s.refundedQty || 0)) / s.quantity) : 0;
                    income += s.total * ratio;
                    cost += s.costSnapshot * ratio;
                });
                return { income, cost, profit: income - cost };
            }
        }
    });

    // ── Módulo Reportes (agregaciones para el dashboard) ───
    Core.registerModule('reports', {
        public: {
            salesByCategory(prefix) {
                const map = {};
                const list = prefix ? Core.DataStore.get('sales').filter(s => s.date.startsWith(prefix)) : Core.DataStore.get('sales');
                list.forEach(s => {
                    const ratio = s.quantity > 0 ? ((s.quantity - (s.refundedQty || 0)) / s.quantity) : 0;
                    map[s.category] = (map[s.category] || 0) + (s.total * ratio);
                });
                return map;
            },
            topProducts(limit = 3) {
                const map = {};
                Core.DataStore.get('sales').forEach(s => {
                    const eff = s.quantity - (s.refundedQty || 0);
                    if (eff > 0) map[s.code] = (map[s.code] || 0) + eff;
                });
                return Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, limit);
            }
        }
    });

    // ── Módulo Notificaciones / Alertas ────────────────────
    // Reacciona a eventos de datos (inventario / umbral) y
    // mantiene un badge con el número de artículos sin stock.
    Core.registerModule('notifications', {
        state: { count: 0 },
        subscribe: {
            'data:inventory'() { const m = Core.getModule('notifications'); if (m) m.refresh(); },
            'setting:pacas_stock_threshold'() { const m = Core.getModule('notifications'); if (m) m.refresh(); }
        },
        public: {
            refresh() {
                const low = Core.getModule('inventory').lowStock();
                const count = low.length;
                const badge = $('notif-badge');
                const bell = $('btn-notifications');
                if (badge) {
                    badge.classList.toggle('show', count > 0);
                    badge.textContent = count;
                }
                if (bell) {
                    bell.title = count > 0
                        ? `${count} artículo(s) con stock bajo`
                        : 'Sin alertas de stock bajo';
                }
                return low;
            }
        }
    });
}

function bootModules() {
    defineModules();

    // Plugins del sistema (57)
    Core.registerPlugin('local-ai', {
        onEnable(ctx) { ctx.bus.on('ai:ask', d => AIAgent.ask(d.q).then(d.onDone)); }
    });
    Core.registerPlugin('cloud-backup', {
        onEnable() { setupAutoBackup(); }
    });
    Core.registerPlugin('pos-connector', {
        public: {
            // Adaptadores para integraciones POS. Se completa con un backend.
            connectors: [
                { id: 'local', name: 'POS Local', active: true },
                { id: 'external', name: 'POS Externo (requiere backend)', active: false }
            ],
            exportProducts() { exportInventoryCSV(); }
        }
    });

    // Módulo de sincronización entre dispositivos (53)
    Core.registerModule('sync', {
        public: {
            syncAcrossTabs() { syncAcrossTabs(); }
        }
    });

    // Reinicia las alertas de stock al arrancar
    const notif = Core.getModule('notifications');
    if (notif) notif.refresh();
}

// ═══════════════════════════════════════════════════════════
// 15. INICIALIZACIÓN
// ═══════════════════════════════════════════════════════════
window.addEventListener('DOMContentLoaded', async () => {
    // Arranca el núcleo y los módulos independientes
    bootModules();

    const userDisplay = $('user-display');
    const configUser = $('config-username');
    const configEmail = $('config-email');
    if(userDisplay) userDisplay.textContent = AppState.user.name;
    if(configUser) configUser.textContent = AppState.user.name;
    if(configEmail) configEmail.textContent = AppState.user.email;

    applyAppearance();
    const authenticated = await ServerAPI.bootstrap().catch(() => false);
    if(authenticated){
        applyAppearance(); updateProfileHeader(); applyRoleGating(); renderAll();
    } else {
        showLockScreen();
    }
    // --- Attach static event listeners (convert from inline onclick) ---
    const bind = (id, fn) => { const el = $(id); if(el) el.addEventListener('click', fn); };

    bind('btn-unlock', checkPin);
    const lockPinInput = $('lock-pin');
    if(lockPinInput) lockPinInput.addEventListener('keydown', (e) => { if(e.key === 'Enter') checkPin(); });
    const invSearch = $('inv-search'); if(invSearch) invSearch.addEventListener('input', filterInventory);
    const salesSearch = $('sales-search'); if(salesSearch) salesSearch.addEventListener('input', filterSales);
    const salesDateFrom = $('sales-date-from'); if(salesDateFrom) salesDateFrom.addEventListener('change', filterSales);
    const salesDateTo = $('sales-date-to'); if(salesDateTo) salesDateTo.addEventListener('change', filterSales);
    bind('btn-open-config', () => switchTab('config'));
    bind('btn-notifications', () => switchTab('dashboard'));
    bind('btn-new-paca', openCreatePaca);
    bind('btn-new-sale', () => openModal('modal-sale'));
    bind('btn-clear-sales-filters', clearSalesFilters);
    bind('btn-save-stock-threshold', saveStockThreshold);
    bind('btn-add-category', addNewCategory);
    bind('btn-add-category-modal', addCategoryFromModal);
    bind('btn-add-branch', addNewBranch);
    bind('btn-open-pin-modal', () => openModal('modal-pin'));
    bind('btn-open-history-modal', () => openModal('modal-history'));
    bind('btn-export-data', exportData);
    bind('btn-execute-sale', handleExecuteSale);
    bind('btn-execute-refund', handleExecuteRefund);
    bind('btn-change-pin', handleChangePin);

    // Nav buttons
    bind('nav-dashboard', () => switchTab('dashboard'));
    bind('nav-inventory', () => switchTab('inventory'));
    bind('nav-sales', () => switchTab('sales'));
    bind('nav-customers', () => switchTab('customers'));
    bind('nav-suppliers', () => switchTab('suppliers'));
    bind('nav-layaways', () => switchTab('layaways'));
    bind('nav-promotions', () => switchTab('promotions'));
    bind('nav-reports', () => switchTab('reports'));
    bind('nav-config', () => switchTab('config'));

    // Nuevos botones de entidades
    bind('btn-new-supplier', () => openSupplierModal());
    bind('btn-save-supplier', handleSaveSupplier);
    bind('btn-new-customer', () => openCustomerModal());
    bind('btn-save-customer', handleSaveCustomer);
    bind('btn-new-promo', () => openPromoModal());
    bind('btn-save-promo', handleSavePromo);
    bind('btn-open-layaway', () => openLayawayModal());
    bind('btn-save-layaway', handleCreateLayaway);
    bind('btn-save-restock', handleRestock);
    bind('btn-checkout-cart', handleCheckoutCart);
    bind('btn-scan', scanBarcode);
    bind('btn-open-cash', openCashRegister);
    bind('btn-save-cash-open', saveCashOpen);
    bind('btn-close-cash', closeCashRegister);
    bind('btn-export-csv', exportInventoryCSV);
    bind('btn-export-excel', exportInventoryExcel);
    bind('btn-import-csv', () => { const f = $('import-inventory-csv'); if (f) f.click(); });
    const importInvCsv = $('import-inventory-csv');
    if(importInvCsv) importInvCsv.addEventListener('change', importInventoryCSV);
    bind('btn-export-report', exportReportCSV);
    bind('btn-print-report', printReport);
    bind('btn-open-ai', openAIAssistant);
    bind('btn-ask-ai', askAI);
    const aiInput = $('ai-input');
    if(aiInput) aiInput.addEventListener('keydown', (e) => { if(e.key === 'Enter') askAI(); });
    bind('btn-save-role', saveSecuritySettings);
    bind('btn-save-plan', savePlanSettings);
    bind('btn-save-ai-key', saveAIKey);
    bind('btn-mark-notif-read', markNotificationsRead);
    bind('btn-clear-notifications', clearNotifications);

    // Formulario Nueva Paca en pasos (43)
    bind('btn-step-next', () => { $('paca-step-1').classList.add('hidden'); $('paca-step-2').classList.remove('hidden'); });
    bind('btn-step-back', () => { $('paca-step-2').classList.add('hidden'); $('paca-step-1').classList.remove('hidden'); });

    // Atajos de teclado, escáner y sincronización
    setupShortcuts();
    setupBarcodeScanner();
    if (Core.getPlugin('cloud-backup') && Core.getPlugin('cloud-backup').enabled) setupAutoBackup();

    // RBAC: ocultar navegación según rol
    applyRoleGating();

    // Modal close buttons
    document.querySelectorAll('[data-close]').forEach(btn => {
        btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });

    // Star rating buttons
    document.querySelectorAll('[data-quality]').forEach(s => {
        s.addEventListener('click', () => setQuality(parseInt(s.dataset.quality)));
    });

    // Import file input
    const importFile = $('import-file');
    if(importFile) importFile.addEventListener('change', importData);

    const profileUpload = $('profile-image-upload');
    if(profileUpload) profileUpload.addEventListener('change', handleProfileImageUpload);
    bind('btn-save-profile', saveProfileSettings);
    bind('btn-clear-avatar', clearProfileAvatar);
    bind('btn-save-theme', saveThemeSettings);
    const themeDarkBtn = $('theme-dark-btn');
    const themeLightBtn = $('theme-light-btn');
    [themeDarkBtn, themeLightBtn].forEach(btn => {
        if(btn) btn.addEventListener('click', () => setThemeMode(btn.dataset.theme));
    });
    syncThemeButtons();

    // Save paca button - centralized handler (create vs edit)
    const btnSavePaca = $('btn-save-paca');
    if(btnSavePaca) {
        btnSavePaca.addEventListener('click', () => {
            if(AppState.editingPacaId) handleUpdatePaca(); else handleSavePaca();
        });
    }
});