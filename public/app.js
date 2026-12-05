const STORAGE_KEY = "eurojackpot-ai-cache";
const FIREBASE_KEY = "eurojackpot-ai-firebase";
const FIREBASE_APP_URL = "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
const FIREBASE_FIRESTORE_URL = "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
const FIREBASE_AUTH_URL = "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
const MODEL_VERSION = "network-frequency-transition-v5";
const SAVED_SET_MODEL_VERSION = "score-v5-network";

const defaultDraws = [
    { date: "20.06.2026", numbers: [7, 14, 23, 35, 48], euro: [3, 10] },
    { date: "17.06.2026", numbers: [5, 18, 21, 33, 46], euro: [1, 8] }
];

const state = loadCache();

document.addEventListener("DOMContentLoaded", () => {
    initNavigation();
    initMobileMenu();
    initClock();
    initControls();
    initAuthControls();
    initFirebaseSettings();
    renderAll();
    connectOnlineModel();
});

function loadCache() {
    const cached = safeJsonParse(localStorage.getItem(STORAGE_KEY)) || {};

    return {
        draws: Array.isArray(cached.draws) && cached.draws.length ? cached.draws : defaultDraws,
        generated: Array.isArray(cached.generated) && cached.generated.length
            ? cached.generated.map(normalizeGeneratedSet)
            : [],
        onlineStats: cached.onlineStats || null,
        setCount: cached.setCount || 12,
        strategy: cached.strategy || "balanced",
        targetScore: Number.isFinite(Number(cached.targetScore)) ? Number(cached.targetScore) : null,
        lastUpdate: cached.lastUpdate || "Cache lokalny",
        source: cached.source || "local",
        db: null,
        firestore: null,
        auth: null,
        authModule: null,
        authObserverStarted: false,
        user: null,
        isAdmin: false,
        savedSets: Array.isArray(cached.savedSets) ? cached.savedSets : [],
        savedSetKeys: Array.isArray(cached.savedSetKeys) ? cached.savedSetKeys : [],
        modelTraining: cached.modelTraining || null,
        loading: false
    };
}

function saveCache() {
    const { db, firestore, auth, authModule, authObserverStarted, user, isAdmin, loading, ...cache } = state;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
}

function initNavigation() {
    const navItems = document.querySelectorAll("[data-view]");
    const views = document.querySelectorAll(".view");
    const sidebar = document.querySelector(".sidebar");

    navItems.forEach(item => {
        item.addEventListener("click", () => {
            if (!state.user) return;
            if (item.dataset.view === "settings" && !state.isAdmin) return;

            const targetView = document.getElementById(item.dataset.view);
            if (!targetView) return;

            views.forEach(view => view.classList.remove("active"));
            targetView.classList.add("active");

            navItems.forEach(nav => nav.classList.remove("active"));
            document
                .querySelectorAll(`[data-view="${item.dataset.view}"]`)
                .forEach(nav => nav.classList.add("active"));

            sidebar?.classList.remove("open");
        });
    });
}

function initMobileMenu() {
    const menuBtn = document.getElementById("menuBtn");
    const sidebar = document.querySelector(".sidebar");
    if (!menuBtn || !sidebar) return;

    menuBtn.addEventListener("click", () => {
        if (!state.user) return;
        sidebar.classList.toggle("open");
    });
    document.addEventListener("click", event => {
        const inside = sidebar.contains(event.target) || menuBtn.contains(event.target);
        if (!inside) sidebar.classList.remove("open");
    });
}

function initClock() {
    const logo = document.querySelector(".logo");
    if (!logo || document.getElementById("clock")) return;

    const clock = document.createElement("span");
    clock.id = "clock";
    logo.appendChild(clock);
    updateClock();
    setInterval(updateClock, 1000);
}

function updateClock() {
    const clock = document.getElementById("clock");
    if (clock) clock.textContent = new Date().toLocaleTimeString("pl-PL");
}

function initControls() {
    const updateBtn = document.getElementById("updateBtn");
    const generateBtn = document.getElementById("generateBtn");
    const trainBtn = document.getElementById("trainBtn");
    const syncBtn = document.getElementById("syncBtn");
    const setCount = document.getElementById("setCount");
    const strategy = document.getElementById("strategySelect");
    const saveDrawBtn = document.getElementById("saveDrawBtn");
    const saveManualSetBtn = document.getElementById("saveManualSetBtn");
    const manualDrawDate = document.getElementById("manualDrawDate");

    if (manualDrawDate && !manualDrawDate.value) manualDrawDate.value = getNextEurojackpotDate();
    initTicketPanelToggles();
    initNumberPickers();

    updateBtn?.addEventListener("click", connectOnlineModel);
    syncBtn?.addEventListener("click", connectOnlineModel);

    generateBtn?.addEventListener("click", () => {
        flashStatus("Generuje zestawy...");
        setTimeout(() => {
            generateOnlineSets();
            renderGenerated();
            saveCache();
            flashStatus("Wygenerowano zestawy z modelu online.");
        }, 20);
    });

    trainBtn?.addEventListener("click", () => {
        flashStatus("Generuje zestawy...");
        setTimeout(() => {
            generateOnlineSets();
            renderGenerated();
            flashStatus("Model online uzyl statystyk z Firestore.");
        }, 20);
    });

    saveDrawBtn?.addEventListener("click", async event => {
        event.preventDefault();
        await saveAdminDraw();
    });

    saveManualSetBtn?.addEventListener("click", async event => {
        event.preventDefault();
        await saveManualSet();
    });

    document.querySelector(".generated-list")?.addEventListener("click", async event => {
        const saveBtn = event.target.closest("[data-save-set]");
        if (!saveBtn) return;
        await saveGeneratedSet(Number(saveBtn.dataset.saveSet));
    });

    document.getElementById("savedSetsList")?.addEventListener("click", async event => {
        const removeBtn = event.target.closest("[data-remove-saved-set]");
        if (!removeBtn) return;
        await removeSavedSet(removeBtn.dataset.removeSavedSet);
    });

    document.querySelectorAll("[data-history-tab]").forEach(tab => {
        tab.addEventListener("click", () => {
            setHistoryTab(tab.dataset.historyTab);
        });
    });

    if (setCount) {
        setCount.value = state.setCount;
        setCount.addEventListener("input", () => {
            state.setCount = Number(setCount.value);
            renderSetCount();
            saveCache();
        });
    }

    if (strategy) {
        strategy.value = state.strategy;
        strategy.addEventListener("change", () => {
            state.strategy = strategy.value;
            flashStatus("Przelaczam strategie...");
            setTimeout(() => {
                generateOnlineSets();
                renderGenerated();
                saveCache();
                flashStatus(`Strategia: ${strategyLabel(state.strategy)}.`);
            }, 20);
        });
    }

    const targetScoreInput = document.getElementById("targetScore");
    if (targetScoreInput) {
        targetScoreInput.value = state.targetScore ?? "";
        targetScoreInput.addEventListener("change", () => {
            const raw = targetScoreInput.value.trim();
            const parsed = raw ? Number(raw) : null;
            state.targetScore = Number.isFinite(parsed) ? clamp(parsed, 52, 97) : null;
            targetScoreInput.value = state.targetScore ?? "";
            flashStatus(state.targetScore ? `Szukam zestawow blisko ${state.targetScore} pkt...` : "Generuje...");
            setTimeout(() => {
                generateOnlineSets();
                renderGenerated();
                saveCache();
                reportTargetScoreOutcome();
            }, 20);
        });
    }
}

function reportTargetScoreOutcome() {
    const target = getTargetScore();
    if (target === null || !state.generated.length) return;

    const closest = state.generated.reduce((best, set) => (
        !best || Math.abs(set.score - target) < Math.abs(best.score - target) ? set : best
    ), null);
    if (!closest) return;

    const diff = Math.round(Math.abs(closest.score - target) * 10) / 10;
    flashStatus(diff <= 1
        ? `Znaleziono zestaw blisko celu: ${closest.score} pkt (cel ${target} pkt).`
        : `Najblizszy osiagalny wynik to ${closest.score} pkt (cel ${target} pkt, roznica ${diff} pkt).`);
}

function initAuthControls() {
    const authForm = document.getElementById("authForm");
    const registerBtn = document.getElementById("registerBtn");
    const logoutBtn = document.getElementById("logoutBtn");

    authForm?.addEventListener("submit", async event => {
        event.preventDefault();
        await signIn();
    });

    registerBtn?.addEventListener("click", async () => {
        await registerUser();
    });

    logoutBtn?.addEventListener("click", async () => {
        if (!state.auth || !state.authModule) return;
        localStorage.removeItem(STORAGE_KEY);
        await state.authModule.signOut(state.auth);
    });
}

function initFirebaseSettings() {
    const config = getFirebaseConfig();
    const fields = getFirebaseFields();

    Object.entries(fields).forEach(([key, input]) => {
        if (input) input.value = config[key] || "";
    });

    document.getElementById("saveFirebaseBtn")?.addEventListener("click", () => {
        const nextConfig = {};
        Object.entries(fields).forEach(([key, input]) => {
            nextConfig[key] = input?.value.trim() || "";
        });
        localStorage.setItem(FIREBASE_KEY, JSON.stringify(nextConfig));
        renderFirebaseStatus(nextConfig);
        connectOnlineModel();
    });

    document.getElementById("testFirebaseBtn")?.addEventListener("click", connectOnlineModel);
}

async function signIn() {
    if (!state.auth || !state.authModule) await connectOnlineModel();
    if (!state.auth || !state.authModule) return;

    const email = document.getElementById("authEmail")?.value.trim();
    const password = document.getElementById("authPassword")?.value;
    if (!email || !password) return setAuthMessage("Podaj email i haslo.");

    try {
        await state.authModule.signInWithEmailAndPassword(state.auth, email, password);
        setAuthMessage("Zalogowano.");
    } catch (error) {
        setAuthMessage(authErrorMessage(error));
    }
}

async function registerUser() {
    if (!state.auth || !state.authModule) await connectOnlineModel();
    if (!state.auth || !state.authModule) return;

    const email = document.getElementById("authEmail")?.value.trim();
    const password = document.getElementById("authPassword")?.value;
    if (!email || !password) return setAuthMessage("Podaj email i haslo.");

    try {
        await state.authModule.createUserWithEmailAndPassword(state.auth, email, password);
        setAuthMessage("Konto utworzone i zalogowane.");
    } catch (error) {
        setAuthMessage(authErrorMessage(error));
    }
}

async function checkAdminRole(uid) {
    if (!state.db || !state.firestore || !uid) return false;

    try {
        const adminDoc = await state.firestore.getDoc(state.firestore.doc(state.db, "admins", uid));
        return adminDoc.exists();
    } catch (error) {
        console.warn("Admin role check failed:", error);
        return false;
    }
}

function renderAuthState() {
    const authScreen = document.getElementById("authScreen");
    const views = document.querySelectorAll(".view");
    const adminPanel = document.getElementById("adminPanel");
    const logoutBtn = document.getElementById("logoutBtn");
    const adminOnlyItems = document.querySelectorAll(".admin-only");
    const lockedItems = [
        document.querySelector(".sidebar"),
        document.querySelector(".bottom-nav"),
        document.getElementById("menuBtn"),
        document.getElementById("updateBtn")
    ].filter(Boolean);

    if (!state.user) {
        authScreen?.classList.add("active");
        views.forEach(view => view.classList.remove("active"));
        document.getElementById("dashboard")?.classList.remove("active");
        adminPanel?.classList.remove("active");
        logoutBtn?.classList.remove("active");
        adminOnlyItems.forEach(item => item.classList.remove("admin-visible"));
        lockedItems.forEach(item => item.classList.add("auth-locked"));
        document.querySelector(".sidebar")?.classList.remove("open");
        return;
    }

    authScreen?.classList.remove("active");
    adminPanel?.classList.toggle("active", state.isAdmin);
    logoutBtn?.classList.add("active");
    lockedItems.forEach(item => item.classList.remove("auth-locked"));
    adminOnlyItems.forEach(item => item.classList.toggle("admin-visible", state.isAdmin));

    const activeView = document.querySelector(".view.active");
    if (!activeView || (activeView.id === "settings" && !state.isAdmin)) {
        views.forEach(view => view.classList.remove("active"));
        document.getElementById("dashboard")?.classList.add("active");
        document.querySelectorAll("[data-view]").forEach(nav => nav.classList.remove("active"));
        document.querySelectorAll('[data-view="dashboard"]').forEach(nav => nav.classList.add("active"));
    }
}

function setAuthMessage(message) {
    const authMessage = document.getElementById("authMessage");
    if (authMessage) authMessage.textContent = message;
}

function setAdminStatus(message) {
    const adminStatus = document.getElementById("adminStatus");
    if (adminStatus) adminStatus.textContent = message;
}

function setManualSetStatus(message) {
    const manualSetStatus = document.getElementById("manualSetStatus");
    if (manualSetStatus) manualSetStatus.textContent = message;
}

function authErrorMessage(error) {
    const code = error?.code || "";
    if (code.includes("invalid-credential")) return "Niepoprawny email lub haslo.";
    if (code.includes("email-already-in-use")) return "Ten email ma juz konto.";
    if (code.includes("weak-password")) return "Haslo jest za slabe. Uzyj minimum 6 znakow.";
    if (code.includes("operation-not-allowed")) return "Wlacz Email/Password w Firebase Authentication.";
    return "Nie udalo sie zalogowac. Sprawdz dane i konfiguracje Auth.";
}

function parseNumberInput(value, count, max) {
    const numbers = String(value || "")
        .split(/[\s,;|]+/)
        .map(item => Number(item))
        .filter(number => Number.isInteger(number));

    const unique = new Set(numbers);
    const valid = numbers.length === count
        && unique.size === count
        && numbers.every(number => number >= 1 && number <= max);

    return valid ? numbers.sort((a, b) => a - b) : null;
}

function initTicketPanelToggles() {
    document.querySelectorAll("[data-ticket-panel-toggle]").forEach(toggle => {
        const panel = document.getElementById(toggle.dataset.ticketPanelToggle);
        if (!panel || toggle.dataset.ready === "true") return;

        toggle.dataset.ready = "true";
        toggle.addEventListener("click", () => {
            const open = panel.hidden;
            panel.hidden = !open;
            toggle.setAttribute("aria-expanded", String(open));
        });
    });
}

function closeTicketPanel(panelId) {
    const panel = document.getElementById(panelId);
    const toggle = document.querySelector(`[data-ticket-panel-toggle="${panelId}"]`);
    if (!panel) return;

    panel.hidden = true;
    toggle?.setAttribute("aria-expanded", "false");
}

function initNumberPickers() {
    document.querySelectorAll("[data-number-picker]").forEach(picker => {
        const target = document.getElementById(picker.dataset.target);
        const max = Number(picker.dataset.max);
        const count = Number(picker.dataset.count);
        if (!target || !max || !count || picker.dataset.ready === "true") return;

        picker.dataset.ready = "true";
        const label = picker.dataset.label || "Liczby";
        picker.innerHTML = `
            <div class="ticket-picker-head">
                <span>${label}</span>
                <strong data-picker-count>0/${count}</strong>
            </div>
            <div class="ticket-number-grid">
                ${Array.from({ length: max }, (_, index) => {
                    const number = index + 1;
                    return `<button class="ticket-number" type="button" data-picker-number="${number}" aria-pressed="false">${String(number).padStart(2, "0")}</button>`;
                }).join("")}
            </div>
        `;

        picker.addEventListener("click", event => {
            const button = event.target.closest("[data-picker-number]");
            if (!button) return;

            const selected = getPickerSelection(picker);
            const value = Number(button.dataset.pickerNumber);
            const isSelected = selected.includes(value);
            if (!isSelected && selected.length >= count) return;

            button.classList.toggle("selected", !isSelected);
            button.setAttribute("aria-pressed", String(!isSelected));
            syncNumberPicker(picker);
        });

        syncNumberPicker(picker);
    });
}

function getPickerSelection(picker) {
    return [...picker.querySelectorAll("[data-picker-number].selected")]
        .map(button => Number(button.dataset.pickerNumber))
        .sort((a, b) => a - b);
}

function syncNumberPicker(picker) {
    const target = document.getElementById(picker.dataset.target);
    const count = Number(picker.dataset.count);
    const selected = getPickerSelection(picker);
    const counter = picker.querySelector("[data-picker-count]");

    if (target) target.value = selected.join(" ");
    if (counter) counter.textContent = `${selected.length}/${count}`;
}

function resetNumberPicker(targetId) {
    const picker = document.querySelector(`[data-number-picker][data-target="${targetId}"]`);
    if (!picker) return;

    picker.querySelectorAll("[data-picker-number].selected").forEach(button => {
        button.classList.remove("selected");
        button.setAttribute("aria-pressed", "false");
    });
    syncNumberPicker(picker);
}

function getNextDrawNumber(date) {
    const existingDraw = state.draws.find(draw => draw.date === date);
    if (existingDraw?.drawNumber) return existingDraw.drawNumber;

    const highestDrawNumber = Math.max(
        0,
        ...state.draws.map(draw => Number(draw.drawNumber) || 0)
    );

    return highestDrawNumber + 1;
}

async function connectOnlineModel() {
    const config = getFirebaseConfig();

    if (!isFirebaseConfigured(config)) {
        state.source = "local";
        renderFirebaseStatus(config);
        flashStatus("Brakuje konfiguracji Firebase.");
        return;
    }

    state.loading = true;
    renderConnectionStatus("Lacze z Firestore...");

    try {
        const appModule = await import(FIREBASE_APP_URL);
        const firestore = await import(FIREBASE_FIRESTORE_URL);
        const authModule = await import(FIREBASE_AUTH_URL);
        const app = appModule.getApps().length ? appModule.getApp() : appModule.initializeApp(config);
        const db = firestore.getFirestore(app);
        const auth = authModule.getAuth(app);

        state.db = db;
        state.firestore = firestore;
        state.auth = auth;
        state.authModule = authModule;

        if (state.authObserverStarted) {
            if (state.user) {
                await loadOnlineData(db, firestore);
                state.source = "online";
                state.loading = false;
                renderAll();
                saveCache();
                renderConnectionStatus("Dane odswiezone z Firestore.");
            }
            return;
        }

        state.authObserverStarted = true;
        authModule.onAuthStateChanged(auth, async user => {
            state.user = user;
            state.isAdmin = false;

            if (!user) {
                state.source = "auth";
                state.loading = false;
                renderAuthState();
                renderConnectionStatus("Zaloguj sie, aby pobrac dane online.");
                return;
            }

            state.isAdmin = await checkAdminRole(user.uid);
            await loadOnlineData(db, firestore);
            state.source = "online";
            state.loading = false;
            renderAll();
            renderAuthState();
            saveCache();
            renderConnectionStatus("Model online aktywny. Dane pobrane z Firestore.");
        });
    } catch (error) {
        console.warn("Firestore connection failed:", error);
        state.source = "auth";
        state.user = null;
        state.isAdmin = false;
        state.loading = false;
        renderAll();
        renderAuthState();
        renderConnectionStatus("Zaloguj sie lub sprawdz konfiguracje Firebase Auth.");
    }
}

async function loadOnlineData(db, firestore) {
    const {
        collection,
        doc,
        getDoc,
        getDocs,
        limit,
        orderBy,
        query
    } = firestore;

    const drawsSnapshot = await getDocs(query(
        collection(db, "draws"),
        orderBy("date", "desc"),
        limit(1200)
    ));

    const onlineDraws = drawsSnapshot.docs
        .map(snapshot => snapshot.data())
        .filter(isValidDraw)
        .map(draw => ({
            date: draw.date,
            displayDate: formatDisplayDate(draw.date),
            drawNumber: draw.drawNumber || null,
            numbers: draw.numbers,
            euro: draw.euro,
            sum: draw.sum || sum(draw.numbers)
        }));

    const statsSnapshot = await getDoc(doc(db, "stats", "current"));
    const generatedSnapshot = await getDoc(doc(db, "generatedSets", "current"));
    const trainingSnapshot = await getDoc(doc(db, "modelTraining", "current"));
    let regenerateGeneratedSets = false;

    if (onlineDraws.length) state.draws = onlineDraws;

    if (statsSnapshot.exists()) {
        state.onlineStats = statsSnapshot.data();
        state.lastUpdate = state.onlineStats.latestDrawDate
            ? `Firestore: ${formatDisplayDate(state.onlineStats.latestDrawDate)}`
            : "Firestore";
    }

    state.modelTraining = trainingSnapshot.exists() ? trainingSnapshot.data() : null;

    if (generatedSnapshot.exists()) {
        const generatedData = generatedSnapshot.data();
        const sets = generatedData.sets;
        if (Array.isArray(sets) && sets.length) {
            if (generatedData.strategy === MODEL_VERSION) {
                const stats = getActiveStats();
                state.generated = sets
                    .map(normalizeGeneratedSet)
                    .map(set => ({
                        ...set,
                        score: scoreSet(set.numbers, set.euro, stats)
                    }))
                    .slice(0, state.setCount);
            } else {
                regenerateGeneratedSets = true;
            }
        }
    }

    await loadSavedSets();

    if (state.onlineStats && (!state.generated.length || regenerateGeneratedSets)) generateOnlineSets();
}

function renderAll() {
    renderDashboard();
    renderGenerated();
    renderSavedSets();
    renderStats();
    renderHistory();
    renderFirebaseStatus(getFirebaseConfig());
    renderAuthState();
    renderSetCount();
}

async function saveAdminDraw() {
    if (!state.user || !state.isAdmin) return setAdminStatus("Tylko admin moze dodawac losowania.");
    if (!state.db || !state.firestore) return setAdminStatus("Brak polaczenia z Firestore.");

    const date = document.getElementById("drawDate")?.value;
    const numbers = parseNumberInput(document.getElementById("drawNumbers")?.value, 5, 50);
    const euro = parseNumberInput(document.getElementById("drawEuro")?.value, 2, 12);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return setAdminStatus("Podaj date losowania.");
    if (!numbers) return setAdminStatus("Podaj 5 unikalnych liczb z zakresu 1-50.");
    if (!euro) return setAdminStatus("Podaj 2 unikalne liczby Euro z zakresu 1-12.");
    const drawNumber = getNextDrawNumber(date);

    const draw = {
        date,
        displayDate: formatDisplayDate(date),
        drawNumber,
        numbers,
        euro,
        sum: sum(numbers),
        source: "admin-panel"
    };

    const nextDrawsMap = new Map(state.draws.map(item => [item.date, item]));
    nextDrawsMap.set(date, draw);
    const nextDraws = Array.from(nextDrawsMap.values())
        .sort((a, b) => b.date.localeCompare(a.date));

    const nextStats = buildStatsForDraws(nextDraws);
    const nextGenerated = generateSetsFromStats(nextStats, 12);

    try {
        const { doc, serverTimestamp, setDoc } = state.firestore;
        await setDoc(doc(state.db, "draws", date), {
            date,
            drawNumber,
            numbers,
            euro,
            sum: draw.sum,
            source: "admin-panel",
            updatedBy: state.user.uid,
            updatedAt: serverTimestamp()
        }, { merge: true });

        await setDoc(doc(state.db, "stats", "current"), {
            ...nextStats,
            updatedBy: state.user.uid,
            updatedAt: serverTimestamp()
        }, { merge: true });

        await setDoc(doc(state.db, "generatedSets", "current"), {
            sets: nextGenerated,
            strategy: MODEL_VERSION,
            updatedBy: state.user.uid,
            updatedAt: serverTimestamp()
        }, { merge: true });

        const evaluatedCount = await evaluateSavedSetsForDraw(draw, nextStats);

        state.draws = nextDraws;
        state.onlineStats = nextStats;
        state.generated = nextGenerated;
        state.lastUpdate = `Firestore: ${formatDisplayDate(date)}`;
        state.source = "online";
        renderAll();
        renderWinningsHistory();
        saveCache();
        setAdminStatus(`Losowanie zapisane. Oceniono zapisane zestawy: ${evaluatedCount}.`);
        document.getElementById("drawForm")?.reset();
        resetNumberPicker("drawNumbers");
        resetNumberPicker("drawEuro");
        closeTicketPanel("drawPanel");
    } catch (error) {
        console.warn("Admin draw save failed:", error);
        setAdminStatus("Nie udalo sie zapisac. Sprawdz role admina i reguly Firestore.");
    }
}

async function evaluateSavedSetsForDraw(draw, stats) {
    const { collection, doc, getDocs, serverTimestamp, setDoc } = state.firestore;
    const snapshot = await getDocs(collection(state.db, "savedSets"));

    const evaluatedSets = [];

    for (const docSnapshot of snapshot.docs) {
        const savedSet = docSnapshot.data();
        if (!Array.isArray(savedSet.numbers) || !Array.isArray(savedSet.euro)) continue;
        if (savedSet.status === "evaluated") continue;
        if (!isSavedSetDueForDraw(savedSet, draw)) continue;

        const matches = compareSetToDraw(savedSet, draw);
        const evaluatedSet = {
            ...savedSet,
            id: docSnapshot.id,
            matches,
            hitQuality: calculateHitQuality(matches),
            features: savedSet.features || getSetFeatures(savedSet.numbers, savedSet.euro, stats)
        };

        evaluatedSets.push(evaluatedSet);

        await setDoc(docSnapshot.ref, {
            status: "evaluated",
            actualDrawDate: draw.date,
            matches,
            hitQuality: evaluatedSet.hitQuality,
            evaluatedAt: serverTimestamp()
        }, { merge: true });
    }

    if (!evaluatedSets.length) return 0;

    state.savedSets = state.savedSets.map(savedSet => {
        const evaluatedSet = evaluatedSets.find(set => set.id === savedSet.id);
        return evaluatedSet
            ? {
                ...savedSet,
                status: "evaluated",
                actualDrawDate: draw.date,
                matches: evaluatedSet.matches,
                hitQuality: evaluatedSet.hitQuality
            }
            : savedSet;
    });

    const modelEvaluatedSets = evaluatedSets.filter(isModelEvaluatedSet);
    if (modelEvaluatedSets.length) {
        const nextTraining = buildUpdatedTraining(modelEvaluatedSets);
        await setDoc(doc(state.db, "modelTraining", "current"), {
            ...nextTraining,
            lastDrawDate: draw.date,
            evaluatedSets: (state.modelTraining?.evaluatedSets || 0) + modelEvaluatedSets.length,
            updatedAt: serverTimestamp(),
            updatedBy: state.user.uid
        }, { merge: true });

        state.modelTraining = {
            ...state.modelTraining,
            ...nextTraining,
            evaluatedSets: (state.modelTraining?.evaluatedSets || 0) + modelEvaluatedSets.length,
            lastDrawDate: draw.date
        };
    }

    return evaluatedSets.length;
}

function isModelEvaluatedSet(set) {
    return set?.source !== "manual";
}

function isSavedSetDueForDraw(savedSet, draw) {
    const targetDate = normalizeDateKey(savedSet.targetDrawDate);
    const drawDate = normalizeDateKey(draw.date);
    return Boolean(targetDate && drawDate && targetDate <= drawDate);
}

function compareSetToDraw(set, draw) {
    const drawNumbers = new Set(draw.numbers);
    const drawEuro = new Set(draw.euro);
    const mainHits = set.numbers.filter(number => drawNumbers.has(number)).length;
    const euroHits = set.euro.filter(number => drawEuro.has(number)).length;

    return {
        mainHits,
        euroHits,
        totalHits: mainHits + euroHits,
        matchedNumbers: set.numbers.filter(number => drawNumbers.has(number)),
        matchedEuro: set.euro.filter(number => drawEuro.has(number))
    };
}

function calculateHitQuality(matches) {
    return clamp((matches.mainHits + matches.euroHits * 1.4) / 7.8, 0, 1);
}

function buildUpdatedTraining(evaluatedSets) {
    const currentWeights = getTrainingWeights();
    const featureTargets = {
        hot: weightedFeatureAverage(evaluatedSets, "hotScore"),
        cold: weightedFeatureAverage(evaluatedSets, "coldScore"),
        overdue: weightedFeatureAverage(evaluatedSets, "overdueScore"),
        sum: weightedFeatureAverage(evaluatedSets, "sumScore"),
        balance: weightedFeatureAverage(evaluatedSets, "balanceScore"),
        spread: weightedFeatureAverage(evaluatedSets, "spreadScore"),
        network: weightedFeatureAverage(evaluatedSets, "networkScore")
    };
    const strategyTargets = buildStrategyTargets(evaluatedSets);

    const weights = {
        ...currentWeights,
        hot: blendWeight(currentWeights.hot, featureTargets.hot),
        cold: blendWeight(currentWeights.cold, featureTargets.cold),
        overdue: blendWeight(currentWeights.overdue, featureTargets.overdue),
        sum: blendWeight(currentWeights.sum, featureTargets.sum),
        balance: blendWeight(currentWeights.balance, featureTargets.balance),
        spread: blendWeight(currentWeights.spread, featureTargets.spread),
        network: blendWeight(currentWeights.network, featureTargets.network),
        balanced: blendWeight(currentWeights.balanced, strategyTargets.balanced)
    };

    if (strategyTargets.hot !== null) weights.hot = blendWeight(weights.hot, strategyTargets.hot);
    if (strategyTargets.cold !== null) weights.cold = blendWeight(weights.cold, strategyTargets.cold);

    return {
        weights,
        lastEvaluation: {
            sets: evaluatedSets.length,
            averageHitAccuracy: Math.round(average(evaluatedSets.map(calculateSetHitAccuracy)) * 1000) / 1000,
            averageHitQuality: Math.round(average(evaluatedSets.map(set => set.hitQuality)) * 1000) / 1000,
            best: evaluatedSets
                .map(set => ({
                    strategy: set.strategy || "balanced",
                    mainHits: set.matches.mainHits,
                    euroHits: set.matches.euroHits,
                    score: set.score || null
                }))
                .sort((a, b) => (b.mainHits + b.euroHits) - (a.mainHits + a.euroHits))
                .slice(0, 5)
        }
    };
}

function weightedFeatureAverage(evaluatedSets, key) {
    const totalQuality = evaluatedSets.reduce((total, set) => total + set.hitQuality, 0);
    if (!totalQuality) return null;

    return evaluatedSets.reduce((total, set) => {
        const featureValue = Number(set.features?.[key]);
        return total + (Number.isFinite(featureValue) ? featureValue : 0.5) * set.hitQuality;
    }, 0) / totalQuality;
}

function buildStrategyTargets(evaluatedSets) {
    const targets = { balanced: null, hot: null, cold: null };

    Object.keys(targets).forEach(strategy => {
        const matchingSets = evaluatedSets.filter(set => (set.strategy || "balanced") === strategy);
        if (!matchingSets.length) return;
        targets[strategy] = average(matchingSets.map(set => set.hitQuality));
    });

    return targets;
}

function blendWeight(current, target) {
    if (target === null || !Number.isFinite(target)) return current;
    const desired = 0.8 + target * 0.45;
    return Math.round(clamp(current * 0.82 + desired * 0.18, 0.65, 1.35) * 1000) / 1000;
}

function renderDashboard() {
    const latest = state.draws[0];
    const ballContainer = document.querySelector(".last-draw .balls");
    if (latest && ballContainer) {
        ballContainer.innerHTML = [
            ...latest.numbers.map(number => `<div class="ball">${number}</div>`),
            ...latest.euro.map(number => `<div class="ball euro">${number}</div>`)
        ].join("");
    }

    const statCards = document.querySelectorAll("#dashboard .stat h3");
    if (statCards[0]) statCards[0].textContent = state.draws.length;
    if (statCards[1]) statCards[1].textContent = state.source === "online" ? "online v2" : "cache";
    if (statCards[2]) statCards[2].textContent = formatHitAccuracy(calculateModelHitAccuracy());
    if (statCards[3]) statCards[3].textContent = state.lastUpdate;

    const [hotCard, coldCard] = document.querySelectorAll("#dashboard .numbers");
    if (hotCard) hotCard.innerHTML = renderNumberChips(getRankedNumbers("hotNumbers", false, 5));
    if (coldCard) coldCard.innerHTML = renderNumberChips(getRankedNumbers("coldNumbers", true, 5));

    renderDashboardHistory();
}

function renderDashboardHistory() {
    const table = document.getElementById("dashboardHistoryTable");
    if (!table) return;

    table.innerHTML = state.draws.slice(0, 3).map(draw => `
        <tr>
            <td>${draw.displayDate || formatDisplayDate(draw.date)}</td>
            <td>${draw.numbers.join(" ")}</td>
            <td>${draw.euro.join(" ")}</td>
            <td>${draw.sum || sum(draw.numbers)}</td>
        </tr>
    `).join("");
}

function renderGenerated() {
    const container = document.querySelector(".generated-list");
    if (!container) return;

    const stats = getActiveStats();
    const targetDrawDate = getNextEurojackpotDate();
    container.innerHTML = state.generated.slice(0, state.setCount).map((set, index) => {
        const isSaved = state.savedSetKeys.includes(buildSavedSetKey(set, targetDrawDate));

        return `
        <div class="generated-item ${isSaved ? "saved" : ""}">
            <span>#${index + 1}</span>
            <div>${set.numbers.join(" ")} | ${set.euro.join(" ")}</div>
            <strong>${scoreSet(set.numbers, set.euro, stats).toFixed(1)} pkt</strong>
            <button class="save-set-btn" data-save-set="${index}" aria-label="${isSaved ? "Zestaw zapisany" : "Zapisz zestaw"}" title="${isSaved ? "Zestaw zapisany" : "Zapisz zestaw"}">
                <i class="${isSaved ? "fa-solid" : "fa-regular"} fa-star"></i>
            </button>
        </div>
    `;
    }).join("");
}

function renderStats() {
    const chart = document.getElementById("frequencyChart");
    const euroHot = document.getElementById("euroHotNumbers");
    const sumRangeBar = document.getElementById("sumRangeBar");
    const stats = getActiveStats();
    const topNumbers = getRankedNumbers("hotNumbers", false, 8);

    if (chart) {
        const maxFrequency = Math.max(...topNumbers.map(item => item.count), 1);
        chart.innerHTML = topNumbers.map(item => `
            <div class="chart-row">
                <span>${item.number}</span>
                <div><strong style="width:${(item.count / maxFrequency) * 100}%"></strong></div>
                <em>${item.count}x</em>
            </div>
        `).join("");
    }

    if (euroHot) euroHot.innerHTML = renderNumberChips(getRankedNumbers("hotEuroNumbers", false, 5));

    if (sumRangeBar) {
        const avg = stats.sumStats?.average || average(state.draws.map(draw => sum(draw.numbers)));
        sumRangeBar.style.width = `${Math.min(Math.max(((avg - 80) / 100) * 100, 0), 100)}%`;
    }

    renderDistributionChart("sumBucketsChart", stats.sumBuckets || []);
    renderDistributionChart("parityChart", stats.parityDistribution || []);
    renderDistributionChart("highLowChart", stats.highLowDistribution || []);
    renderDistributionChart("decadeChart", stats.decadeCoverage || []);
    renderTopPairs(stats.topPairs || []);
    renderAiInsights(stats);
}

function renderDistributionChart(id, items) {
    const container = document.getElementById(id);
    if (!container) return;

    const maxCount = Math.max(...items.map(item => item.count), 1);
    container.innerHTML = items.map(item => `
        <div class="mini-bar">
            <span>${item.label}</span>
            <div><strong style="width:${(item.count / maxCount) * 100}%"></strong></div>
            <em>${item.ratio ?? 0}%</em>
        </div>
    `).join("");
}

function renderTopPairs(items) {
    const container = document.getElementById("topPairsList");
    if (!container) return;

    container.innerHTML = items.slice(0, 8).map(item => `
        <div class="combo-row">
            <span>${item.pair || item.combo}</span>
            <strong>${item.count}x</strong>
        </div>
    `).join("");
}

function renderAiInsights(stats) {
    const container = document.getElementById("aiInsightList");
    if (!container) return;

    const generated = state.generated.slice(0, state.setCount);
    const generatedFeatures = generated.map(set => getSetFeatures(set.numbers, set.euro, stats));
    const avgPopularityRisk = generatedFeatures.length
        ? Math.round(average(generatedFeatures.map(item => item.popularityRisk)) * 1000) / 10
        : 0;
    const avgProfileScore = generatedFeatures.length
        ? Math.round(average(generatedFeatures.map(item => item.sumProfileScore + item.parityProfileScore + item.highLowProfileScore).map(value => value / 3)) * 1000) / 10
        : 0;

    const insights = [
        ["Srednia suma", stats.sumStats?.average || "--"],
        ["Ryzyko popularnosci AI", `${avgPopularityRisk}%`],
        ["Dopasowanie profilu AI", `${avgProfileScore}%`],
        ["Najczestszy profil sum", getTopDistributionLabel(stats.sumBuckets)]
    ];

    container.innerHTML = insights.map(([label, value]) => `
        <div class="insight-row">
            <span>${label}</span>
            <strong>${value}</strong>
        </div>
    `).join("");
}

function renderHistory() {
    const table = document.getElementById("historyTable");
    if (table) {
        table.innerHTML = state.draws.map(draw => `
            <tr>
                <td>${draw.displayDate || formatDisplayDate(draw.date)}</td>
                <td>${draw.numbers.join(" ")}</td>
                <td>${draw.euro.join(" ")}</td>
                <td>${draw.sum || sum(draw.numbers)}</td>
            </tr>
        `).join("");
    }

    renderWinningsHistory();
}

function renderWinningsHistory() {
    const container = document.getElementById("winningsHistoryPanel");
    if (!container) return;

    const winnings = getEvaluatedSavedSets();

    if (!winnings.length) {
        container.innerHTML = `
            <section class="empty-state">
                <i class="fa-regular fa-circle-check"></i>
                <p class="muted">Historia wygranych pojawi sie po dodaniu wyniku losowania dla zapisanych zestawow.</p>
            </section>
        `;
        return;
    }

    container.innerHTML = winnings.map(set => renderSavedSetCard(set, { history: true })).join("");
}

function setHistoryTab(tabName) {
    const drawPanel = document.getElementById("drawHistoryPanel");
    const winsPanel = document.getElementById("winningsHistoryPanel");

    document.querySelectorAll("[data-history-tab]").forEach(tab => {
        tab.classList.toggle("active", tab.dataset.historyTab === tabName);
    });

    if (drawPanel) drawPanel.hidden = tabName !== "draws";
    if (winsPanel) winsPanel.hidden = tabName !== "wins";
}

function renderSavedSets() {
    const container = document.getElementById("savedSetsList");
    if (!container) return;

    const savedSets = [...(state.savedSets || [])]
        .filter(set => set.status !== "evaluated")
        .sort((a, b) => String(b.targetDrawDate || "").localeCompare(String(a.targetDrawDate || "")));

    if (!savedSets.length) {
        container.innerHTML = `
            <section class="card empty-state">
                <i class="fa-regular fa-star"></i>
                <p class="muted">Nie masz jeszcze zapisanych zestawow. Kliknij gwiazdke przy wygenerowanym zestawie.</p>
            </section>
        `;
        return;
    }

    container.innerHTML = savedSets.map(set => renderSavedSetCard(set)).join("");
}

function renderSavedSetCard(set, options = {}) {
    const evaluated = set.status === "evaluated";
    const matches = set.matches || {};
    const numbers = sanitizeNumberSet(set.numbers, 5, 50);
    const euro = sanitizeNumberSet(set.euro, 2, 12);
    const sourceIcon = set.source === "manual"
        ? `<i class="fa-solid fa-hand saved-source-icon" title="Zestaw dodany recznie"></i>`
        : `<i class="fa-solid fa-brain saved-source-icon" title="Zestaw z generatora AI"></i>`;
    const statusText = evaluated
        ? `${matches.mainHits || 0}/5 + ${matches.euroHits || 0}/2`
        : "Oczekuje";

    return `
        <article class="saved-set-card card ${evaluated ? "evaluated" : "pending"} ${options.history ? "history-card" : ""}">
            <div class="saved-set-top">
                <span>${formatDisplayDate(set.targetDrawDate)}</span>
                <div>
                    ${sourceIcon}
                    <strong>${options.history ? statusText : evaluated ? "Oceniony" : "Oczekuje"}</strong>
                    ${!evaluated && !options.history ? `
                        <button class="save-set-btn saved-remove-btn" data-remove-saved-set="${set.id}" aria-label="Usun zapisany zestaw" title="Usun zapisany zestaw">
                            <i class="fa-solid fa-star"></i>
                        </button>
                    ` : ""}
                </div>
            </div>
            <div class="saved-set-numbers">
                ${numbers.map(number => `<span class="${matches.matchedNumbers?.includes(number) ? "hit" : ""}">${number}</span>`).join("")}
                ${euro.map(number => `<span class="euro ${matches.matchedEuro?.includes(number) ? "hit" : ""}">${number}</span>`).join("")}
            </div>
            <div class="saved-set-meta">
                <span>${set.source === "manual" ? "Wlasny" : "AI"} · ${set.strategyLabel || strategyLabel(set.strategy)}</span>
                <span>${Number(set.score || 0).toFixed(1)} pkt</span>
                <span>${evaluated ? `${matches.mainHits || 0}/5 + ${matches.euroHits || 0}/2` : "Przed losowaniem"}</span>
            </div>
        </article>
    `;
}

function getEvaluatedSavedSets() {
    return [...(state.savedSets || [])]
        .filter(set => set.status === "evaluated")
        .sort((a, b) => String(b.actualDrawDate || b.targetDrawDate || "").localeCompare(String(a.actualDrawDate || a.targetDrawDate || "")));
}

function getModelEvaluatedSets() {
    return getEvaluatedSavedSets().filter(isModelEvaluatedSet);
}

function calculateSetHitAccuracy(set) {
    const matches = set?.matches || {};
    const mainHits = Number(matches.mainHits) || 0;
    const euroHits = Number(matches.euroHits) || 0;
    return clamp((mainHits + euroHits) / 7, 0, 1);
}

function calculateModelHitAccuracy() {
    const evaluatedSets = getModelEvaluatedSets();
    if (!evaluatedSets.length) return null;

    return average(evaluatedSets.map(calculateSetHitAccuracy));
}

function formatHitAccuracy(value) {
    if (!Number.isFinite(value)) return "--";
    return `${(value * 100).toFixed(1)}%`;
}

function renderFirebaseStatus(config) {
    const status = document.getElementById("firebaseStatus");
    if (!status) return;

    const missing = Object.entries(config)
        .filter(([, value]) => !value || value.includes("TU_WKLEJ"))
        .map(([key]) => key);

    if (missing.length) {
        status.className = "firebase-status warning";
        status.textContent = `Do uzupelnienia: ${missing.join(", ")}`;
        return;
    }

    status.className = `firebase-status ${state.source === "online" ? "ready" : "warning"}`;
    status.textContent = state.source === "online"
        ? `Online: ${config.projectId}`
        : `Skonfigurowano: ${config.projectId}. Czekam na polaczenie.`;
}

function renderConnectionStatus(message) {
    const status = document.getElementById("modelStatus");
    if (!status) return;
    status.textContent = message;
    status.classList.add("pulse");
    setTimeout(() => status.classList.remove("pulse"), 600);
}

function flashStatus(message) {
    renderConnectionStatus(message);
    showToast(message);
}

function showToast(message) {
    const toast = document.getElementById("toast");
    if (!toast) return;

    toast.textContent = message;
    toast.classList.add("active");
    clearTimeout(showToast.timeout);
    showToast.timeout = setTimeout(() => {
        toast.classList.remove("active");
    }, 2600);
}

function renderSetCount() {
    const setCount = document.getElementById("setCountValue");
    if (setCount) setCount.textContent = state.setCount;
}

async function loadSavedSets() {
    if (!state.user || !state.db || !state.firestore) {
        state.savedSets = [];
        state.savedSetKeys = [];
        return;
    }

    try {
        const { collection, getDocs, query, where } = state.firestore;
        const snapshot = await getDocs(query(
            collection(state.db, "savedSets"),
            where("ownerUid", "==", state.user.uid)
        ));

        state.savedSets = snapshot.docs
            .map(docSnapshot => ({
                id: docSnapshot.id,
                ...docSnapshot.data()
            }))
            .filter(set => Array.isArray(set.numbers) && Array.isArray(set.euro));
        state.savedSetKeys = state.savedSets
            .map(set => set.setKey)
            .filter(Boolean);
    } catch (error) {
        console.warn("Saved sets load failed:", error);
        state.savedSets = [];
        state.savedSetKeys = [];
    }
}

async function saveGeneratedSet(index) {
    if (!state.user) return flashStatus("Zaloguj sie, aby zapisac zestaw.");
    if (!state.db || !state.firestore) return flashStatus("Brak polaczenia z Firestore.");

    const set = state.generated[index];
    if (!set) return;

    await saveSetToFirestore({
        numbers: set.numbers,
        euro: set.euro,
        targetDrawDate: getNextEurojackpotDate(),
        source: "generated",
        strategy: state.strategy
    });
}

async function saveManualSet() {
    if (!state.user) return setManualSetStatus("Zaloguj sie, aby zapisac zestaw.");
    if (!state.db || !state.firestore) return setManualSetStatus("Brak polaczenia z Firestore.");

    const targetDrawDate = document.getElementById("manualDrawDate")?.value || getNextEurojackpotDate();
    const numbers = parseNumberInput(document.getElementById("manualNumbers")?.value, 5, 50);
    const euro = parseNumberInput(document.getElementById("manualEuro")?.value, 2, 12);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDrawDate)) return setManualSetStatus("Podaj date losowania.");
    if (!numbers) return setManualSetStatus("Podaj 5 unikalnych liczb z zakresu 1-50.");
    if (!euro) return setManualSetStatus("Podaj 2 unikalne liczby Euro z zakresu 1-12.");

    await saveSetToFirestore({
        numbers,
        euro,
        targetDrawDate,
        source: "manual"
    });
}

async function saveSetToFirestore({ numbers, euro, targetDrawDate, source, strategy }) {
    const stats = getActiveStats();
    const features = getSetFeatures(numbers, euro, stats);
    const detectedStrategy = strategy || detectSetStrategy(features);
    const score = scoreSetWithStrategy(numbers, euro, stats, detectedStrategy);
    const set = { numbers, euro };
    const setKey = buildSavedSetKey(set, targetDrawDate);

    if (state.savedSetKeys.includes(setKey)) {
        const message = `Ten zestaw jest juz zapisany na ${formatDisplayDate(targetDrawDate)}.`;
        if (source === "manual") setManualSetStatus(message);
        flashStatus(message);
        return;
    }

    const savedSet = {
        ownerUid: state.user.uid,
        setKey,
        targetDrawDate,
        numbers,
        euro,
        score,
        features,
        strategy: detectedStrategy,
        strategyLabel: strategyLabel(detectedStrategy),
        source,
        modelVersion: SAVED_SET_MODEL_VERSION,
        status: "pending"
    };

    try {
        const { doc, serverTimestamp, setDoc } = state.firestore;
        await setDoc(doc(state.db, "savedSets", `${state.user.uid}_${setKey}`), {
            ...savedSet,
            status: "pending",
            createdAt: serverTimestamp()
        });

        state.savedSetKeys = [...state.savedSetKeys, setKey];
        state.savedSets = [
            {
                id: `${state.user.uid}_${setKey}`,
                ...savedSet
            },
            ...state.savedSets
        ];
        renderGenerated();
        renderSavedSets();
        saveCache();
        const message = `Zapisano zestaw: ${strategyLabel(detectedStrategy)}, ${score.toFixed(1)} pkt.`;
        if (source === "manual") {
            setManualSetStatus(message);
            document.getElementById("manualSetForm")?.reset();
            const manualDrawDate = document.getElementById("manualDrawDate");
            if (manualDrawDate) manualDrawDate.value = getNextEurojackpotDate();
            resetNumberPicker("manualNumbers");
            resetNumberPicker("manualEuro");
            closeTicketPanel("manualSetPanel");
        }
        flashStatus(message);
    } catch (error) {
        console.warn("Save generated set failed:", error);
        const message = "Nie udalo sie zapisac zestawu. Sprawdz polaczenie i reguly Firestore.";
        if (source === "manual") setManualSetStatus(message);
        flashStatus(message);
    }
}

async function removeSavedSet(id) {
    if (!state.user) return flashStatus("Zaloguj sie, aby usunac zestaw.");
    if (!state.db || !state.firestore) return flashStatus("Brak polaczenia z Firestore.");

    const savedSet = state.savedSets.find(set => set.id === id);
    if (!savedSet) return;
    if (savedSet.status === "evaluated") {
        flashStatus("Ocenione zestawy zostaja w historii modelu.");
        return;
    }

    try {
        const { deleteDoc, doc } = state.firestore;
        await deleteDoc(doc(state.db, "savedSets", id));

        state.savedSets = state.savedSets.filter(set => set.id !== id);
        state.savedSetKeys = state.savedSetKeys.filter(key => key !== savedSet.setKey);
        renderGenerated();
        renderSavedSets();
        saveCache();
        flashStatus("Zestaw usuniety z zapisanych.");
    } catch (error) {
        console.warn("Remove saved set failed:", error);
        flashStatus("Nie udalo sie usunac zestawu. Sprobuj ponownie.");
    }
}

function generateOnlineSets() {
    const stats = getActiveStats();
    state.generated = generateSetsFromStats(stats, state.setCount);
}

function generateSetsFromStats(stats, count) {
    const mainItems = buildWeightedItemsFromStats(stats.mainFrequency, stats.overdueNumbers, 50, stats, false);
    const euroItems = buildWeightedItemsFromStats(stats.euroFrequency, stats.overdueEuroNumbers, 12, stats, true);
    const targetCount = Math.max(1, Number(count) || 1);
    // Wieksza pula kandydatow, gdy szukamy konkretnej docelowej punktacji -
    // zwieksza szanse trafienia blisko zadanej wartosci.
    const candidateCount = Math.max(500, targetCount * (getTargetScore() !== null ? 110 : 90));
    const candidates = [];
    const seen = new Set();
    let attempts = 0;

    while (candidates.length < candidateCount && attempts < candidateCount * 8) {
        attempts += 1;
        const numbers = weightedPick(mainItems, 5).sort((a, b) => a - b);
        const euro = weightedPick(euroItems, 2).sort((a, b) => a - b);
        const key = `${numbers.join("-")}|${euro.join("-")}`;
        if (seen.has(key)) continue;
        seen.add(key);

        candidates.push({
            id: candidates.length + 1,
            numbers,
            euro,
            score: scoreSet(numbers, euro, stats),
            modelVersion: MODEL_VERSION,
            createdAt: new Date().toISOString()
        });
    }

    return selectDiverseSets(candidates, targetCount, stats);
}

function buildWeightedItemsFromStats(frequency = [], overdue = [], max, stats = {}, euro = false) {
    const frequencyMap = new Map(frequency.map(item => [Number(item.number), Number(item.count) || 0]));
    const overdueMap = new Map((overdue || []).map(item => [Number(item.number), Number(item.drawsAgo) || 0]));
    const weights = getTrainingWeights();

    return Array.from({ length: max }, (_, index) => {
        const number = index + 1;
        const count = frequencyMap.get(number) || 0;
        const overdueScore = Math.min(overdueMap.get(number) || 0, 16);
        const networkBoost = euro
            ? transitionPotentialForNumber(number, stats.latestDrawEuro, stats.euroTransitionStats) * 8
            : transitionPotentialForNumber(number, stats.latestDrawNumbers, stats.transitionStats) * 10
                + jumpPotentialForNumber(number, stats.latestDrawNumbers, stats.jumpStats) * 5;
        const repeatBoost = euro
            ? (stats.latestDrawEuro || []).includes(number) ? 0.8 : 0
            : (stats.latestDrawNumbers || []).includes(number) ? 1.1 : 0;
        const strategyBoost = state.strategy === "hot"
            ? count * 2 * weights.hot + networkBoost * weights.network
            : state.strategy === "cold"
                ? Math.max(0, 80 - count) * weights.cold + networkBoost * 0.35 * weights.network
                : state.strategy === "historical"
                    ? networkBoost * 1.6 * weights.network + count * 0.6 * weights.balanced + repeatBoost
                    : state.strategy === "natural"
                        // Rozklad prawie plaski - nie unikamy skupisk ani sasiedztwa juz
                        // na etapie doboru liczb, tylko lekko preferujemy czestsze liczby.
                        ? count * 0.35 * weights.balanced + overdueScore * 0.3 * weights.overdue
                        : state.strategy === "hybrid"
                            ? count * 1.1 * weights.balanced + overdueScore * 0.5 * weights.overdue + networkBoost * 0.9 * weights.network + repeatBoost * 0.6
                            : count * weights.balanced + overdueScore * 0.7 * weights.overdue + networkBoost * weights.network + repeatBoost;

        return {
            number,
            weight: Math.max(1, 1 + strategyBoost)
        };
    });
}

function scoreSet(numbers, euro, stats) {
    return scoreSetWithStrategy(numbers, euro, stats, state.strategy);
}

function scoreSetWithStrategy(numbers, euro, stats, strategy) {
    const rawScore = computeRawFinalScore(numbers, euro, stats, strategy);
    const calibration = getScoreCalibration(stats, strategy);
    return mapScoreToDisplay(rawScore, calibration);
}

function computeRawFinalScore(numbers, euro, stats, strategy) {
    const features = getSetFeatures(numbers, euro, stats);
    const weights = getTrainingWeights();

    const strategyScore = buildStrategyScore(strategy, features, weights);

    // profileScore juz NIE zawiera comboScore ani networkScore - te dwa maja
    // teraz wlasna, jednoznaczna wage w finalScore ponizej, zamiast byc
    // policzone dwa razy (raz tutaj, raz osobno) jak w poprzedniej wersji.
    const profileScore = weightedScore([
        [features.sumProfileScore, 0.28],
        [features.parityProfileScore, 0.22],
        [features.highLowProfileScore, 0.20],
        [features.decadeProfileScore, 0.18],
        [features.consecutiveProfileScore, 0.12]
    ]);

    // Dla strategii "natural" kary za popularnosc/rozstep sa mocno przyciszone -
    // ta strategia celowo NIE zaklada z gory, ze sasiadujace liczby czy
    // skupiska sa "zle".
    const popularityWeight = strategy === "natural" ? 0.03 : 0.14;
    const spreadWeight = strategy === "natural" ? 0.02 : 0.05;

    return clamp(weightedScore([
        [strategyScore, 0.36],
        [profileScore, 0.22],
        [features.comboScore, 0.18],
        [features.networkScore, 0.12 * weights.network],
        [features.popularityScore, popularityWeight],
        [features.spreadScore, spreadWeight],
        [features.historicalDiversityScore, 0.03]
    ]), 0, 1);
}

// Punktacja 52-97 ma sens tylko wtedy, gdy rzeczywiscie osiagalne wyniki
// rozciagaja sie na caly ten zakres. Poniewaz finalScore to wazona srednia
// ~7 niezaleznych wskaznikow, jednoczesne trafienie w maksimum wszystkich
// jest statystycznie prawie niemozliwe (a dla strategii "hybrid" dodatkowo
// hot i cold ciagna wynik w przeciwne strony) - bez kalibracji realne wyniki
// mieszcza sie w waskim pasmie (np. 75-86) i reszta skali jest martwa.
// Dlatego skalujemy wyswietlany wynik wzgledem tego, co dana strategia
// FAKTYCZNIE potrafi wygenerowac dla aktualnych statystyk.
const scoreCalibrationCache = new Map();

function getScoreCalibration(stats, strategy) {
    const cacheKey = [
        strategy,
        stats.latestDrawDate || "",
        stats.drawsCount || 0,
        JSON.stringify(getTrainingWeights())
    ].join("|");

    if (scoreCalibrationCache.has(cacheKey)) return scoreCalibrationCache.get(cacheKey);

    const previousStrategy = state.strategy;
    state.strategy = strategy;

    const mainItems = buildWeightedItemsFromStats(stats.mainFrequency, stats.overdueNumbers, 50, stats, false);
    const euroItems = buildWeightedItemsFromStats(stats.euroFrequency, stats.overdueEuroNumbers, 12, stats, true);

    let min = Infinity;
    let max = -Infinity;
    const sampleSize = 800;
    const seen = new Set();
    let sampled = 0;
    let attempts = 0;

    while (sampled < sampleSize && attempts < sampleSize * 4) {
        attempts += 1;
        const numbers = weightedPick(mainItems, 5).sort((a, b) => a - b);
        const euro = weightedPick(euroItems, 2).sort((a, b) => a - b);
        const key = `${numbers.join("-")}|${euro.join("-")}`;
        if (seen.has(key)) continue;
        seen.add(key);
        sampled += 1;

        const raw = computeRawFinalScore(numbers, euro, stats, strategy);
        if (raw < min) min = raw;
        if (raw > max) max = raw;
    }

    state.strategy = previousStrategy;

    if (!Number.isFinite(min) || !Number.isFinite(max)) {
        min = 0.3;
        max = 0.75;
    }

    const calibration = { min, max: Math.max(max, min + 0.03) };
    scoreCalibrationCache.set(cacheKey, calibration);
    if (scoreCalibrationCache.size > 30) {
        scoreCalibrationCache.delete(scoreCalibrationCache.keys().next().value);
    }

    return calibration;
}

function mapScoreToDisplay(rawScore, calibration) {
    const span = Math.max(calibration.max - calibration.min, 0.02);
    const normalized = clamp((rawScore - calibration.min) / span, 0, 1);
    return Math.round((52 + normalized * 45) * 10) / 10;
}

function buildStrategyScore(strategy, features, weights) {
    if (strategy === "hot") {
        return weightedScore([
            [features.hotScore, 0.58 * weights.hot],
            [features.sumScore, 0.18 * weights.sum],
            [features.balanceScore, 0.14 * weights.balance],
            [features.spreadScore, 0.10 * weights.spread]
        ]);
    }

    if (strategy === "cold") {
        return weightedScore([
            [features.coldScore, 0.42 * weights.cold],
            [features.overdueScore, 0.28 * weights.overdue],
            [features.sumScore, 0.16 * weights.sum],
            [features.balanceScore, 0.08 * weights.balance],
            [features.spreadScore, 0.06 * weights.spread]
        ]);
    }

    if (strategy === "historical") {
        // Historyczna: dominuje dopasowanie do par/trojek/czworek i sieci
        // przejsc miedzy losowaniami, hot/overdue tylko jako dopelnienie.
        return weightedScore([
            [features.comboScore, 0.40],
            [features.networkScore, 0.30 * weights.network],
            [features.hotScore, 0.18 * weights.hot],
            [features.overdueScore, 0.12 * weights.overdue]
        ]);
    }

    if (strategy === "natural") {
        // Losowosc naturalna: nie unika skupisk ani liczb sasiadujacych,
        // opiera sie na neutralnym rozkladzie hot/cold i sieci przejsc.
        return weightedScore([
            [1 - Math.abs(features.hotScore - 0.5), 0.30],
            [features.overdueScore, 0.15 * weights.overdue],
            [features.sumScore, 0.20 * weights.sum],
            [features.networkScore, 0.20 * weights.network],
            [features.comboScore, 0.15]
        ]);
    }

    if (strategy === "hybrid") {
        // AI Hybrid: laczy wszystkie metody i uśrednia ich oceny, z naciskiem
        // na klasyczna, historyczna i naturalna (hot/cold jako dodatek).
        const balanced = buildStrategyScore("balanced", features, weights);
        const historical = buildStrategyScore("historical", features, weights);
        const natural = buildStrategyScore("natural", features, weights);
        const hot = buildStrategyScore("hot", features, weights);
        const cold = buildStrategyScore("cold", features, weights);

        return weightedScore([
            [balanced, 0.30],
            [historical, 0.30],
            [natural, 0.20],
            [hot, 0.10],
            [cold, 0.10]
        ]);
    }

    // "balanced" / Klasyczna (domyslna)
    return weightedScore([
        [1 - Math.abs(features.hotScore - 0.52), 0.34 * weights.balanced],
        [features.overdueScore, 0.20 * weights.overdue],
        [features.sumScore, 0.22 * weights.sum],
        [features.balanceScore, 0.14 * weights.balance],
        [features.spreadScore, 0.10 * weights.spread]
    ]);
}

function detectSetStrategy(features) {
    if (features.hotScore >= 0.58 && features.hotScore - features.coldScore >= 0.14) return "hot";
    if (features.coldScore >= 0.58 && features.coldScore - features.hotScore >= 0.14) return "cold";
    return "balanced";
}

function getSetFeatures(numbers, euro, stats) {
    const setSum = sum(numbers);
    const avgSum = stats.sumStats?.average || 125;
    const hotScore = (
        normalizeFrequencyScore(numbers, stats.mainFrequency, 50) * 0.72
        + normalizeFrequencyScore(euro, stats.euroFrequency, 12) * 0.28
    );
    const evenCount = numbers.filter(number => number % 2 === 0).length;
    const highCount = numbers.filter(number => number > 25).length;
    const consecutiveCount = countClosePairs(numbers, 1);
    const decadeCount = countOccupiedDecades(numbers);
    const popularityRisk = estimatePopularityRisk(numbers, euro);
    const transitionScore = historicalTransitionScore(numbers, stats.latestDrawNumbers, stats.transitionStats);
    const euroTransitionScore = historicalTransitionScore(euro, stats.latestDrawEuro, stats.euroTransitionStats);
    const repeatPatternScore = repeatPatternScoreForSet(numbers, stats);
    const jumpScore = historicalJumpScore(numbers, stats.latestDrawNumbers, stats.jumpStats);
    const networkScore = weightedScore([
        [transitionScore, 0.42],
        [repeatPatternScore, 0.24],
        [jumpScore, 0.22],
        [euroTransitionScore, 0.12]
    ]);

    return {
        hotScore,
        coldScore: 1 - hotScore,
        overdueScore: (
            normalizeOverdueScore(numbers, stats.overdueNumbers, 18) * 0.72
            + normalizeOverdueScore(euro, stats.overdueEuroNumbers, 12) * 0.28
        ),
        sumScore: 1 - clamp(Math.abs(setSum - avgSum) / 55, 0, 1),
        balanceScore: 1 - clamp(Math.abs(evenCount - 2.5) / 2.5, 0, 1),
        spreadScore: normalizeSpreadScore(numbers),
        sumProfileScore: distributionScore(stats.sumBuckets, getSumBucketLabel(setSum)),
        parityProfileScore: distributionScore(stats.parityDistribution, `${evenCount} parz.`),
        highLowProfileScore: distributionScore(stats.highLowDistribution, `${5 - highCount}/${highCount}`),
        decadeProfileScore: distributionScore(stats.decadeCoverage, `${decadeCount} dek.`),
        consecutiveProfileScore: distributionScore(stats.consecutiveDistribution, `${Math.min(consecutiveCount, 3)} par`),
        comboScore: historicalCombinationScore(numbers, stats),
        transitionScore,
        euroTransitionScore,
        repeatPatternScore,
        jumpScore,
        networkScore,
        popularityScore: 1 - popularityRisk,
        popularityRisk,
        historicalDiversityScore: historicalDiversityScore(numbers, euro)
    };
}

function getTrainingWeights() {
    return {
        hot: 1,
        cold: 1,
        balanced: 1,
        overdue: 1,
        sum: 1,
        balance: 1,
        spread: 1,
        network: 1,
        ...(state.modelTraining?.weights || {})
    };
}

function weightedScore(items) {
    const totalWeight = items.reduce((total, [, weight]) => total + weight, 0);
    if (!totalWeight) return 0;

    return items.reduce((total, [value, weight]) => total + value * weight, 0) / totalWeight;
}

function normalizeFrequencyScore(values, frequency = [], max) {
    const counts = new Map(frequency.map(item => [Number(item.number), Number(item.count) || 0]));
    const allCounts = Array.from({ length: max }, (_, index) => counts.get(index + 1) || 0);
    const minCount = Math.min(...allCounts);
    const maxCount = Math.max(...allCounts);
    const range = Math.max(1, maxCount - minCount);

    return average(values.map(number => ((counts.get(number) || 0) - minCount) / range));
}

function normalizeOverdueScore(values, overdue = [], cap) {
    const overdueMap = new Map(overdue.map(item => [Number(item.number), Number(item.drawsAgo) || 0]));
    return average(values.map(number => clamp((overdueMap.get(number) || 0) / cap, 0, 1)));
}

function normalizeSpreadScore(numbers) {
    // Mierzy wylacznie rozstep zestawu (czy liczby pokrywaja szeroki zakres 1-50).
    // Kara za same sasiedztwo liczb zyje juz tylko w estimatePopularityRisk,
    // zeby nie karac tego samego wzorca dwa razy w finalScore.
    const sorted = [...numbers].sort((a, b) => a - b);
    const range = sorted[sorted.length - 1] - sorted[0];

    return 1 - clamp(Math.abs(range - 32) / 40, 0, 1);
}

function buildStatsFromDraws() {
    return buildStatsForDraws(state.draws);
}

function buildStatsForDraws(draws) {
    const sortedDraws = [...draws].sort((a, b) => b.date.localeCompare(a.date));
    const mainFrequency = buildFrequencyForDraws(sortedDraws, false, 50);
    const euroFrequency = buildFrequencyForDraws(sortedDraws, true, 12);
    const lastSeen = buildLastSeen(sortedDraws);
    const sums = sortedDraws.map(draw => sum(draw.numbers));
    const pairStats = buildCombinationStats(sortedDraws, 2, 30);
    const tripleStats = buildCombinationStats(sortedDraws, 3, 20);
    const quadStats = buildCombinationStats(sortedDraws, 4, 12);
    const transitionStats = buildTransitionStats(sortedDraws, "numbers", 70);
    const euroTransitionStats = buildTransitionStats(sortedDraws, "euro", 36);
    const jumpStats = buildJumpStats(sortedDraws, 50);

    return {
        drawsCount: sortedDraws.length,
        latestDrawDate: sortedDraws[0]?.date || null,
        latestDrawNumbers: sortedDraws[0]?.numbers || [],
        latestDrawEuro: sortedDraws[0]?.euro || [],
        oldestDrawDate: sortedDraws[sortedDraws.length - 1]?.date || null,
        mainFrequency,
        euroFrequency,
        hotNumbers: rankByCount(mainFrequency, false, 10),
        coldNumbers: rankByCount(mainFrequency, true, 10),
        hotEuroNumbers: rankByCount(euroFrequency, false, 5),
        coldEuroNumbers: rankByCount(euroFrequency, true, 5),
        overdueNumbers: rankOverdue(lastSeen.main, 10),
        overdueEuroNumbers: rankOverdue(lastSeen.euro, 5),
        topPairs: pairStats.slice(0, 20).map(({ combo, count }) => ({ pair: combo, count })),
        pairStats,
        tripleStats,
        quadStats,
        transitionStats,
        euroTransitionStats,
        jumpStats,
        sumBuckets: buildDistribution(sortedDraws, draw => getSumBucketLabel(sum(draw.numbers)), getSumBucketLabels()),
        parityDistribution: buildDistribution(sortedDraws, draw => `${draw.numbers.filter(number => number % 2 === 0).length} parz.`, ["0 parz.", "1 parz.", "2 parz.", "3 parz.", "4 parz.", "5 parz."]),
        highLowDistribution: buildDistribution(sortedDraws, draw => {
            const high = draw.numbers.filter(number => number > 25).length;
            return `${5 - high}/${high}`;
        }, ["5/0", "4/1", "3/2", "2/3", "1/4", "0/5"]),
        decadeCoverage: buildDistribution(sortedDraws, draw => `${countOccupiedDecades(draw.numbers)} dek.`, ["1 dek.", "2 dek.", "3 dek.", "4 dek.", "5 dek."]),
        consecutiveDistribution: buildDistribution(sortedDraws, draw => `${Math.min(countClosePairs(draw.numbers, 1), 3)} par`, ["0 par", "1 par", "2 par", "3 par"]),
        repeatDistribution: buildRepeatDistribution(sortedDraws),
        sumStats: {
            min: Math.min(...sums),
            max: Math.max(...sums),
            average: Math.round(average(sums) * 100) / 100
        }
    };
}

function getRankedNumbers(key, ascending, limit) {
    const onlineItems = state.onlineStats?.[key];
    if (Array.isArray(onlineItems) && onlineItems.length) return onlineItems.slice(0, limit);

    const stats = buildStatsFromDraws();
    const fallback = stats[key] || rankByCount(buildFrequency(key.includes("Euro"), key.includes("Euro") ? 12 : 50), ascending, limit);
    return fallback.slice(0, limit);
}

function buildFrequency(euro, max) {
    return buildFrequencyForDraws(state.draws, euro, max);
}

function buildFrequencyForDraws(draws, euro, max) {
    const counts = new Map(Array.from({ length: max }, (_, index) => [index + 1, 0]));
    draws.forEach(draw => {
        const values = euro ? draw.euro : draw.numbers;
        values.forEach(number => counts.set(number, (counts.get(number) || 0) + 1));
    });
    return Array.from(counts, ([number, count]) => ({ number, count }));
}

function buildLastSeen(draws) {
    const main = new Map();
    const euro = new Map();

    draws.forEach((draw, index) => {
        draw.numbers.forEach(number => {
            if (!main.has(number)) main.set(number, index);
        });
        draw.euro.forEach(number => {
            if (!euro.has(number)) euro.set(number, index);
        });
    });

    return { main, euro };
}

function rankOverdue(lastSeen, limit) {
    return Array.from(lastSeen, ([number, drawsAgo]) => ({ number, drawsAgo }))
        .sort((a, b) => b.drawsAgo - a.drawsAgo)
        .slice(0, limit);
}

function buildPairs(draws) {
    const counts = new Map();

    draws.forEach(draw => {
        for (let i = 0; i < draw.numbers.length; i += 1) {
            for (let j = i + 1; j < draw.numbers.length; j += 1) {
                const pair = `${draw.numbers[i]}-${draw.numbers[j]}`;
                counts.set(pair, (counts.get(pair) || 0) + 1);
            }
        }
    });

    return Array.from(counts, ([pair, count]) => ({ pair, count }))
        .sort((a, b) => b.count - a.count);
}

function getActiveStats() {
    const localStats = buildStatsFromDraws();
    if (!state.onlineStats) return localStats;

    return {
        ...localStats,
        ...state.onlineStats,
        sumBuckets: state.onlineStats.sumBuckets || localStats.sumBuckets,
        parityDistribution: state.onlineStats.parityDistribution || localStats.parityDistribution,
        highLowDistribution: state.onlineStats.highLowDistribution || localStats.highLowDistribution,
        decadeCoverage: state.onlineStats.decadeCoverage || localStats.decadeCoverage,
        consecutiveDistribution: state.onlineStats.consecutiveDistribution || localStats.consecutiveDistribution,
        pairStats: state.onlineStats.pairStats || localStats.pairStats,
        tripleStats: state.onlineStats.tripleStats || localStats.tripleStats,
        quadStats: state.onlineStats.quadStats || localStats.quadStats,
        transitionStats: state.onlineStats.transitionStats || localStats.transitionStats,
        euroTransitionStats: state.onlineStats.euroTransitionStats || localStats.euroTransitionStats,
        jumpStats: state.onlineStats.jumpStats || localStats.jumpStats,
        repeatDistribution: state.onlineStats.repeatDistribution || localStats.repeatDistribution,
        latestDrawNumbers: state.onlineStats.latestDrawNumbers || localStats.latestDrawNumbers,
        latestDrawEuro: state.onlineStats.latestDrawEuro || localStats.latestDrawEuro,
        topPairs: state.onlineStats.topPairs || localStats.topPairs
    };
}

function selectDiverseSets(candidates, count, stats) {
    const pool = [...candidates].sort((a, b) => b.score - a.score);
    const target = getTargetScore();
    const selected = [];

    while (selected.length < count && pool.length) {
        let bestIndex = 0;
        let bestValue = -Infinity;

        pool.slice(0, Math.min(pool.length, 160)).forEach((candidate, index) => {
            const diversityPenalty = selected.length ? average(selected.map(set => setOverlapScore(candidate, set))) : 0;

            if (target !== null) {
                // Tryb docelowej punktacji: szukamy kandydata jak najblizszego
                // zadanej wartosci, roznorodnosc dziala tylko jako drobny
                // rozstrzygajacy czynnik miedzy rownie bliskimi kandydatami.
                const closeness = 1 - clamp(Math.abs(candidate.score - target) / 20, 0, 1);
                const value = closeness * 100 - diversityPenalty * 6;
                if (value > bestValue) {
                    bestValue = value;
                    bestIndex = index;
                }
                return;
            }

            const features = getSetFeatures(candidate.numbers, candidate.euro, stats);
            const popularityPenaltyWeight = state.strategy === "natural" ? 1 : 4;
            const value = candidate.score - diversityPenalty * 18 - features.popularityRisk * popularityPenaltyWeight;
            if (value > bestValue) {
                bestValue = value;
                bestIndex = index;
            }
        });

        const [chosen] = pool.splice(bestIndex, 1);
        selected.push({
            ...chosen,
            id: selected.length + 1,
            // W trybie docelowej punktacji zachowujemy realny wynik kandydata
            // (a nie heurystyke closeness), zeby uzytkownik widzial faktyczna
            // punktacje wygenerowanego zestawu.
            score: target !== null ? chosen.score : Math.round(Math.max(50, bestValue) * 10) / 10
        });
    }

    return selected;
}

function getTargetScore() {
    const value = Number(state.targetScore);
    return Number.isFinite(value) && value > 0 ? clamp(value, 52, 97) : null;
}

function setOverlapScore(a, b) {
    const mainOverlap = a.numbers.filter(number => b.numbers.includes(number)).length / 5;
    const euroOverlap = a.euro.filter(number => b.euro.includes(number)).length / 2;
    return mainOverlap * 0.75 + euroOverlap * 0.25;
}

function buildCombinationStats(draws, size, limit) {
    const counts = new Map();

    draws.forEach(draw => {
        getCombinations(draw.numbers, size).forEach(combo => {
            const key = combo.join("-");
            counts.set(key, (counts.get(key) || 0) + 1);
        });
    });

    return Array.from(counts, ([combo, count]) => ({ combo, count }))
        .sort((a, b) => b.count - a.count || a.combo.localeCompare(b.combo))
        .slice(0, limit);
}

function buildTransitionStats(draws, key, limit) {
    const counts = new Map();

    for (let index = 0; index < draws.length - 1; index += 1) {
        const current = draws[index][key] || [];
        const previous = draws[index + 1][key] || [];
        previous.forEach(source => {
            current.forEach(target => {
                const link = `${source}-${target}`;
                counts.set(link, (counts.get(link) || 0) + 1);
            });
        });
    }

    return Array.from(counts, ([link, count]) => {
        const [source, target] = link.split("-").map(Number);
        return { source, target, count };
    })
        .sort((a, b) => b.count - a.count || a.source - b.source || a.target - b.target)
        .slice(0, limit);
}

function buildJumpStats(draws, limit) {
    const counts = new Map();

    for (let index = 0; index < draws.length - 1; index += 1) {
        const current = draws[index].numbers || [];
        const previous = draws[index + 1].numbers || [];
        previous.forEach(source => {
            current.forEach(target => {
                const delta = target - source;
                if (delta === 0 || Math.abs(delta) > 18) return;
                counts.set(delta, (counts.get(delta) || 0) + 1);
            });
        });
    }

    return Array.from(counts, ([delta, count]) => ({ delta, count }))
        .sort((a, b) => b.count - a.count || Math.abs(a.delta) - Math.abs(b.delta))
        .slice(0, limit);
}

function buildRepeatDistribution(draws) {
    const labels = ["0 powt.", "1 powt.", "2 powt.", "3 powt.", "4 powt.", "5 powt."];
    const counts = new Map(labels.map(label => [label, 0]));

    for (let index = 0; index < draws.length - 1; index += 1) {
        const current = new Set(draws[index].numbers || []);
        const previous = draws[index + 1].numbers || [];
        const repeats = previous.filter(number => current.has(number)).length;
        const label = `${repeats} powt.`;
        counts.set(label, (counts.get(label) || 0) + 1);
    }

    const total = Math.max(draws.length - 1, 0);
    return Array.from(counts, ([label, count]) => ({
        label,
        count,
        ratio: total ? Math.round((count / total) * 1000) / 10 : 0
    }));
}

function getCombinations(values, size, start = 0, prefix = [], result = []) {
    if (prefix.length === size) {
        result.push(prefix);
        return result;
    }

    for (let index = start; index <= values.length - (size - prefix.length); index += 1) {
        getCombinations(values, size, index + 1, [...prefix, values[index]], result);
    }

    return result;
}

function buildDistribution(draws, getLabel, labels) {
    const counts = new Map(labels.map(label => [label, 0]));
    draws.forEach(draw => {
        const label = getLabel(draw);
        counts.set(label, (counts.get(label) || 0) + 1);
    });
    return Array.from(counts, ([label, count]) => ({
        label,
        count,
        ratio: draws.length ? Math.round((count / draws.length) * 1000) / 10 : 0
    }));
}

function getSumBucketLabels() {
    return ["15-74", "75-99", "100-124", "125-149", "150-174", "175-250"];
}

function getSumBucketLabel(value) {
    if (value < 75) return "15-74";
    if (value < 100) return "75-99";
    if (value < 125) return "100-124";
    if (value < 150) return "125-149";
    if (value < 175) return "150-174";
    return "175-250";
}

function countClosePairs(numbers, distance) {
    const sorted = [...numbers].sort((a, b) => a - b);
    return sorted.slice(1).filter((number, index) => number - sorted[index] <= distance).length;
}

function countOccupiedDecades(numbers) {
    return new Set(numbers.map(number => Math.floor((number - 1) / 10))).size;
}

function distributionScore(distribution = [], label) {
    if (!distribution.length) return 0.5;
    const maxCount = Math.max(...distribution.map(item => item.count), 1);
    const found = distribution.find(item => item.label === label);
    return clamp(((found?.count || 0) / maxCount) * 0.85 + 0.15, 0, 1);
}

function historicalCombinationScore(numbers, stats) {
    const pairScore = combinationMatchScore(numbers, stats.pairStats, 2);
    const tripleScore = combinationMatchScore(numbers, stats.tripleStats, 3);
    const quadScore = combinationMatchScore(numbers, stats.quadStats, 4);
    return weightedScore([
        [pairScore, 0.58],
        [tripleScore, 0.30],
        [quadScore, 0.12]
    ]);
}

function historicalTransitionScore(values, latestValues = [], links = []) {
    if (!values.length || !latestValues.length || !links.length) return 0.5;
    return average(values.map(number => transitionPotentialForNumber(number, latestValues, links)));
}

function transitionPotentialForNumber(number, latestValues = [], links = []) {
    if (!latestValues.length || !links.length) return 0.5;
    const latestSet = new Set(latestValues.map(Number));
    const relevant = links.filter(item => latestSet.has(Number(item.source)));
    if (!relevant.length) return 0.5;
    const maxCount = Math.max(...relevant.map(item => Number(item.count) || 0), 1);
    const score = relevant
        .filter(item => Number(item.target) === Number(number))
        .reduce((total, item) => total + (Number(item.count) || 0), 0) / maxCount;
    return clamp(score * 0.82 + 0.18, 0, 1);
}

function repeatPatternScoreForSet(numbers, stats) {
    const latest = stats.latestDrawNumbers || [];
    if (!latest.length) return 0.5;
    const repeatCount = numbers.filter(number => latest.includes(number)).length;
    return distributionScore(stats.repeatDistribution, `${repeatCount} powt.`);
}

function historicalJumpScore(numbers, latestNumbers = [], jumpStats = []) {
    if (!numbers.length || !latestNumbers.length || !jumpStats.length) return 0.5;
    return average(numbers.map(number => jumpPotentialForNumber(number, latestNumbers, jumpStats)));
}

function jumpPotentialForNumber(number, latestNumbers = [], jumpStats = []) {
    if (!latestNumbers.length || !jumpStats.length) return 0.5;
    const maxCount = Math.max(...jumpStats.map(item => Number(item.count) || 0), 1);
    const deltas = new Set(latestNumbers.map(source => Number(number) - Number(source)));
    const score = jumpStats
        .filter(item => deltas.has(Number(item.delta)))
        .reduce((total, item) => total + (Number(item.count) || 0), 0) / maxCount;
    return clamp(score * 0.78 + 0.22, 0, 1);
}

function combinationMatchScore(numbers, items = [], size) {
    if (!items.length) return 0.45;
    const counts = new Map(items.map(item => [item.combo || item.pair, Number(item.count) || 0]));
    const maxCount = Math.max(...items.map(item => Number(item.count) || 0), 1);
    const combos = getCombinations(numbers, size);
    const score = average(combos.map(combo => (counts.get(combo.join("-")) || 0) / maxCount));
    return clamp(score * 0.8 + 0.2, 0, 1);
}

function historicalDiversityScore(numbers, euro) {
    // Lekko wazona roznorodnosc wzgledem OSTATNICH REALNYCH losowan (nie
    // tylko wzgledem innych zestawow w tej samej partii, jak robi to juz
    // selectDiverseSets). Celowo ma niska wage w finalScore, zeby nie
    // dominowac nad sygnalami statystycznymi.
    const recentDraws = (state.draws || []).slice(0, 20);
    if (!recentDraws.length) return 0.7;

    const overlaps = recentDraws.map(draw => {
        const mainOverlap = numbers.filter(number => (draw.numbers || []).includes(number)).length / 5;
        const euroOverlap = euro.filter(number => (draw.euro || []).includes(number)).length / 2;
        return mainOverlap * 0.7 + euroOverlap * 0.3;
    });

    return clamp(1 - average(overlaps), 0, 1);
}

function estimatePopularityRisk(numbers, euro) {
    const sorted = [...numbers].sort((a, b) => a - b);
    const lowCount = sorted.filter(number => number <= 31).length;
    const veryLowCount = sorted.filter(number => number <= 12).length;
    const highCount = sorted.filter(number => number > 31).length;
    const consecutivePairs = countClosePairs(sorted, 1);
    const endingCounts = new Map();

    sorted.forEach(number => {
        const ending = number % 10;
        endingCounts.set(ending, (endingCounts.get(ending) || 0) + 1);
    });

    const repeatedEndings = Math.max(...endingCounts.values());
    const arithmeticLike = sorted.slice(2).filter((number, index) => {
        const gapA = sorted[index + 1] - sorted[index];
        const gapB = number - sorted[index + 1];
        return Math.abs(gapA - gapB) <= 1;
    }).length;
    const euroLow = euro.filter(number => number <= 6).length;

    // Kara za sasiadujace liczby jest celowo tlumiona (sqrt, nie suma liniowa):
    // pierwsza sasiadujaca para kosztuje niewiele, kolejne (skupisko 3+ liczb)
    // kosztuja juz prawie nic dodatkowego. Historia losowan pokazuje, ze takie
    // uklady pojawiaja sie czesciej, niz podpowiada intuicja, wiec nie powinny
    // byc karane tak samo mocno jak "popularne" wzorce typu same niskie liczby.
    const consecutivePenalty = consecutivePairs > 0 ? 0.02 * Math.sqrt(consecutivePairs) : 0;

    return clamp(
        lowCount * 0.06
        + veryLowCount * 0.025
        + (highCount === 0 ? 0.12 : 0)
        + consecutivePenalty
        + (repeatedEndings >= 3 ? 0.09 : 0)
        + arithmeticLike * 0.03
        + euroLow * 0.02,
        0,
        1
    );
}

function rankByCount(items, ascending, limit) {
    return [...items]
        .sort((a, b) => ascending ? a.count - b.count : b.count - a.count)
        .slice(0, limit);
}

function weightedPick(items, count) {
    const available = [...items];
    const selected = [];

    while (selected.length < count && available.length) {
        const totalWeight = available.reduce((total, item) => total + item.weight, 0);
        let cursor = Math.random() * totalWeight;
        const index = available.findIndex(item => {
            cursor -= item.weight;
            return cursor <= 0;
        });
        const safeIndex = index >= 0 ? index : available.length - 1;
        selected.push(available[safeIndex].number);
        available.splice(safeIndex, 1);
    }

    return selected;
}

function normalizeGeneratedSet(set) {
    return {
        id: set?.id || null,
        numbers: sanitizeNumberSet(set?.numbers, 5, 50),
        euro: sanitizeNumberSet(set?.euro, 2, 12),
        score: Number.isFinite(Number(set?.score)) ? Number(set.score) : 90
    };
}

function sanitizeNumberSet(values, count, max) {
    if (Array.isArray(values) && values.length === count) {
        return values.map(Number).sort((a, b) => a - b);
    }

    const result = [];
    while (result.length < count) {
        const number = Math.floor(Math.random() * max) + 1;
        if (!result.includes(number)) result.push(number);
    }
    return result.sort((a, b) => a - b);
}

function getFirebaseConfig() {
    const saved = safeJsonParse(localStorage.getItem(FIREBASE_KEY));
    const fileConfig = window.firebaseConfig || {};

    if (isFirebaseConfigured(fileConfig)) return fileConfig;

    const savedConfig = isFirebaseConfigured(saved || {}) ? saved : {};

    return {
        ...fileConfig,
        ...savedConfig
    };
}

function getFirebaseFields() {
    return {
        apiKey: document.getElementById("fbApiKey"),
        authDomain: document.getElementById("fbAuthDomain"),
        projectId: document.getElementById("fbProjectId"),
        storageBucket: document.getElementById("fbStorageBucket"),
        messagingSenderId: document.getElementById("fbMessagingSenderId"),
        appId: document.getElementById("fbAppId")
    };
}

function isFirebaseConfigured(config) {
    return ["apiKey", "authDomain", "projectId", "storageBucket", "messagingSenderId", "appId"]
        .every(key => config[key] && !config[key].includes("TU_WKLEJ"));
}

function isValidDraw(draw) {
    return draw
        && Array.isArray(draw.numbers)
        && Array.isArray(draw.euro)
        && draw.numbers.length === 5
        && draw.euro.length === 2;
}

function renderNumberChips(items) {
    return items.map(item => `<span>${item.number}</span>`).join("");
}

function getTopDistributionLabel(items = []) {
    if (!items.length) return "--";
    return [...items].sort((a, b) => b.count - a.count)[0]?.label || "--";
}

function formatDisplayDate(value) {
    if (/^\d{2}\.\d{2}\.\d{4}$/.test(value)) return value;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        const [year, month, day] = value.split("-");
        return `${day}.${month}.${year}`;
    }
    return value || "";
}

function normalizeDateKey(value) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return value;
    if (/^\d{2}\.\d{2}\.\d{4}$/.test(value || "")) {
        const [day, month, year] = value.split(".");
        return `${year}-${month}-${day}`;
    }
    return "";
}

function getNextEurojackpotDate() {
    const drawDays = [2, 5];
    const date = new Date();

    for (let offset = 0; offset <= 7; offset += 1) {
        const candidate = new Date(date);
        candidate.setDate(date.getDate() + offset);
        if (drawDays.includes(candidate.getDay())) {
            return toIsoDate(candidate);
        }
    }

    return toIsoDate(date);
}

function toIsoDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
}

function buildSavedSetKey(set, targetDrawDate) {
    return [
        targetDrawDate,
        sanitizeNumberSet(set.numbers, 5, 50).join("-"),
        sanitizeNumberSet(set.euro, 2, 12).join("-")
    ].join("_");
}

function strategyLabel(strategy) {
    const labels = {
        balanced: "Klasyczna",
        historical: "Historyczna",
        natural: "Losowość naturalna",
        hybrid: "AI Hybrid",
        hot: "Hot numbers",
        cold: "Cold numbers"
    };

    return labels[strategy] || labels.balanced;
}

function average(values) {
    const clean = values.filter(value => Number.isFinite(value));
    if (!clean.length) return 125;
    return clean.reduce((total, value) => total + value, 0) / clean.length;
}

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}

function safeJsonParse(value) {
    try {
        return value ? JSON.parse(value) : null;
    } catch {
        return null;
    }
}

function sum(values) {
    return values.reduce((total, value) => total + Number(value), 0);
}
