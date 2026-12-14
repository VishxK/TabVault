const DEFAULT_CATEGORIES = [
    { id: 'all', name: 'All Links', icon: 'layers' },
    { id: 'work', name: 'Work', icon: 'briefcase' },
    { id: 'dev', name: 'Development', icon: 'code' },
    { id: 'personal', name: 'Personal', icon: 'user' },
    { id: 'social', name: 'Social', icon: 'share-2' }
];

const INITIAL_BOOKMARKS = [
    { id: '1', title: 'GitHub', url: 'https://github.com', category: 'dev', tags: ['code', 'git', 'repo'], notes: 'Code hosting and collaboration platform.', isFavorite: false, createdAt: Date.now() },
    { id: '2', title: 'Tailwind CSS Docs', url: 'https://tailwindcss.com/docs', category: 'dev', tags: ['css', 'frontend', 'docs'], notes: 'Utility-first CSS framework documentation.', isFavorite: false, createdAt: Date.now() - 100000 },
    { id: '3', title: 'YouTube', url: 'https://youtube.com', category: 'social', tags: ['video', 'media', 'entertainment'], notes: 'Video platform for tutorials and entertainment.', isFavorite: false, createdAt: Date.now() - 200000 }
];

const supabaseClient = window.supabase.createClient(
    window.TABVAULT_SUPABASE_CONFIG.url,
    window.TABVAULT_SUPABASE_CONFIG.anonKey
);
let currentUser = null;
let cloudSyncQueue = Promise.resolve();
let loadedAccountId = null;

let state = {
    categories: JSON.parse(localStorage.getItem('tv_categories')) || DEFAULT_CATEGORIES,
    bookmarks: JSON.parse(localStorage.getItem('tv_bookmarks')) || INITIAL_BOOKMARKS,
    activeCategory: 'all',
    activeTag: null,
    searchQuery: ''
};
state.bookmarks = state.bookmarks.map(bookmark => ({
    ...bookmark,
    isFavorite: bookmark.isFavorite === true
}));
let guestState = {
    categories: state.categories.map(category => ({ ...category })),
    bookmarks: state.bookmarks.map(bookmark => ({ ...bookmark }))
};

const $ = id => document.getElementById(id);
const bookmarksGrid = $('bookmarksGrid');
const emptyState = $('emptyState');
const categoryList = $('categoryList');
const tagCloud = $('tagCloud');
const searchInput = $('searchInput');
const currentCategoryTitle = $('currentCategoryTitle');
const bookmarkCount = $('bookmarkCount');
const activeTagFilter = $('activeTagFilter');
const activeTagName = $('activeTagName');
const bookmarkModal = $('bookmarkModal');
const bookmarkForm = $('bookmarkForm');
const modalTitle = $('modalTitle');
const bookmarkIdInput = $('bookmarkId');
const bookmarkUrlInput = $('bookmarkUrl');
const bookmarkTitleInput = $('bookmarkTitle');
const bookmarkCategoryInput = $('bookmarkCategory');
const bookmarkTagsInput = $('bookmarkTags');
const bookmarkNotesInput = $('bookmarkNotes');
const emptyAddExistingBtn = $('emptyAddExistingBtn');
const existingBookmarksModal = $('existingBookmarksModal');
const existingBookmarksList = $('existingBookmarksList');
const existingBookmarksFolderName = $('existingBookmarksFolderName');
const existingBookmarksSelectionCount = $('existingBookmarksSelectionCount');
const existingBookmarksSearch = $('existingBookmarksSearch');
const deleteBookmarkModal = $('deleteBookmarkModal');
const deleteBookmarkWarning = $('deleteBookmarkWarning');
const deleteBookmarkTitleLabel = $('deleteBookmarkTitleLabel');
const deleteBookmarkConfirmation = $('deleteBookmarkConfirmation');
const confirmDeleteBookmark = $('confirmDeleteBookmark');
const exportFolderModal = $('exportFolderModal');
const exportFolderSelect = $('exportFolderSelect');
const authModal = $('authModal');
const accountButton = $('accountButton');
const signOutButton = $('signOutButton');
const themeToggle = $('themeToggle');
let pendingDeleteBookmark = null;
let existingBookmarkSelection = new Set();
let bookmarkSearchIndex = new Fuse(state.bookmarks, {
    keys: ['title', 'url'],
    threshold: 0.35,
    ignoreLocation: true,
    minMatchCharLength: 2
});

function rebuildSearchIndex() {
    bookmarkSearchIndex.setCollection(state.bookmarks);
}

function saveToStorage() {
    const userId = currentUser?.id;
    const categoryKey = userId ? `tv_categories_${userId}` : 'tv_categories';
    const bookmarkKey = userId ? `tv_bookmarks_${userId}` : 'tv_bookmarks';
    const snapshot = {
        categories: state.categories.map(category => ({ ...category })),
        bookmarks: state.bookmarks.map(bookmark => ({ ...bookmark }))
    };
    localStorage.setItem(categoryKey, JSON.stringify(snapshot.categories));
    localStorage.setItem(bookmarkKey, JSON.stringify(snapshot.bookmarks));

    if (userId && loadedAccountId === userId) {
        cloudSyncQueue = cloudSyncQueue
            .then(() => currentUser?.id === userId ? syncAccountData(userId, snapshot) : undefined)
            .catch(error => {
                console.error('Supabase sync failed:', error);
                showToast(`Cloud sync failed: ${error.message}`, 'error');
            });
    } else {
        if (!userId) guestState = snapshot;
    }
}

function getAccountLocalState(userId) {
    const categories = localStorage.getItem(`tv_categories_${userId}`);
    const bookmarks = localStorage.getItem(`tv_bookmarks_${userId}`);
    if (!categories || !bookmarks) return null;
    return {
        categories: JSON.parse(categories),
        bookmarks: JSON.parse(bookmarks)
    };
}

function writeAccountLocalState(userId) {
    localStorage.setItem(`tv_categories_${userId}`, JSON.stringify(state.categories));
    localStorage.setItem(`tv_bookmarks_${userId}`, JSON.stringify(state.bookmarks));
}

function updateAuthControls() {
    accountButton.textContent = currentUser ? currentUser.email : 'Sign in';
    accountButton.title = currentUser ? `Signed in as ${currentUser.email}` : 'Sign in to sync your bookmarks';
    accountButton.classList.toggle('max-w-40', Boolean(currentUser));
    accountButton.classList.toggle('truncate', Boolean(currentUser));
    signOutButton.classList.toggle('hidden', !currentUser);
}

async function syncTable(tableName, userId, rows) {
    if (rows.length) {
        const { error } = await supabaseClient
            .from(tableName)
            .upsert(rows, { onConflict: 'user_id,id' });
        if (error) throw error;
    }

    const { data: existingRows, error: selectError } = await supabaseClient
        .from(tableName)
        .select('id')
        .eq('user_id', userId);
    if (selectError) throw selectError;

    const rowIds = new Set(rows.map(row => row.id));
    const obsoleteIds = existingRows
        .map(row => row.id)
        .filter(id => !rowIds.has(id));
    if (obsoleteIds.length) {
        const { error } = await supabaseClient
            .from(tableName)
            .delete()
            .eq('user_id', userId)
            .in('id', obsoleteIds);
        if (error) throw error;
    }
}

async function syncAccountData(userId, snapshot) {
    const categories = snapshot.categories
        .filter(category => category.id !== 'all' && category.id !== 'starred')
        .map((category, position) => ({
            user_id: userId,
            id: category.id,
            name: category.name,
            icon: category.icon || 'folder',
            position
        }));
    const bookmarks = snapshot.bookmarks.map((bookmark, position) => ({
        user_id: userId,
        id: String(bookmark.id),
        title: bookmark.title,
        url: bookmark.url,
        category: bookmark.category,
        tags: bookmark.tags || [],
        notes: bookmark.notes || '',
        is_favorite: bookmark.isFavorite === true,
        created_at: Number(bookmark.createdAt) || Date.now(),
        position
    }));

    await syncTable('user_categories', userId, categories);
    await syncTable('user_bookmarks', userId, bookmarks);
}

async function loadAccountData(user) {
    const userId = user.id;
    const [categoriesResult, bookmarksResult] = await Promise.all([
        supabaseClient.from('user_categories').select('id,name,icon,position').eq('user_id', userId).order('position'),
        supabaseClient.from('user_bookmarks').select('id,title,url,category,tags,notes,is_favorite,created_at,position').eq('user_id', userId).order('position')
    ]);
    if (categoriesResult.error) throw categoriesResult.error;
    if (bookmarksResult.error) throw bookmarksResult.error;

    const cloudCategories = categoriesResult.data.map(category => ({
        id: category.id,
        name: category.name,
        icon: category.icon
    }));
    const cloudBookmarks = bookmarksResult.data.map(bookmark => ({
            id: bookmark.id,
            title: bookmark.title,
            url: bookmark.url,
            category: bookmark.category,
            tags: bookmark.tags || [],
            notes: bookmark.notes || '',
            isFavorite: bookmark.is_favorite,
            createdAt: Number(bookmark.created_at)
    }));
    const accountLocalState = getAccountLocalState(userId);
    const migrateGuestState = localStorage.getItem('tv_legacy_data_migrated') !== 'true';
    const migrationSource = migrateGuestState
        ? accountLocalState || guestState
        : accountLocalState;
    const localDataToMerge = migrateGuestState ? migrationSource : null;
    const hasCloudData = cloudCategories.length > 0 || cloudBookmarks.length > 0;

    if (hasCloudData) {
        const categoriesById = new Map(DEFAULT_CATEGORIES.map(category => [category.id, { ...category }]));
        (localDataToMerge?.categories || []).forEach(category => {
            if (category.id !== 'all' && category.id !== 'starred') {
                categoriesById.set(category.id, { ...category });
            }
        });
        cloudCategories.forEach(category => categoriesById.set(category.id, category));
        state.categories = [...categoriesById.values()];

        const bookmarksById = new Map((localDataToMerge?.bookmarks || []).map(bookmark => [
            String(bookmark.id),
            { ...bookmark, isFavorite: bookmark.isFavorite === true }
        ]));
        cloudBookmarks.forEach(bookmark => bookmarksById.set(String(bookmark.id), bookmark));
        state.bookmarks = [...bookmarksById.values()];
    } else {
        state.categories = migrationSource?.categories?.length
            ? migrationSource.categories.map(category => ({ ...category }))
            : DEFAULT_CATEGORIES.map(category => ({ ...category }));
        state.bookmarks = migrationSource?.bookmarks?.map(bookmark => ({
            ...bookmark,
            isFavorite: bookmark.isFavorite === true
        })) || [];
    }

    await syncAccountData(userId, {
        categories: state.categories,
        bookmarks: state.bookmarks
    });
    if (migrateGuestState) {
        localStorage.setItem('tv_legacy_data_migrated', 'true');
    }
    writeAccountLocalState(userId);
    loadedAccountId = userId;
    rebuildSearchIndex();
    renderCategoryOptions();
    renderCategories();
    renderTags();
    renderBookmarks();
}

async function handleAuthSession(session) {
    const user = session?.user || null;
    if (!user) {
        if (currentUser) {
            currentUser = null;
            loadedAccountId = null;
            state.categories = guestState.categories.map(category => ({ ...category }));
            state.bookmarks = guestState.bookmarks.map(bookmark => ({ ...bookmark }));
            rebuildSearchIndex();
            renderCategoryOptions();
            renderCategories();
            renderTags();
            renderBookmarks();
        }
        updateAuthControls();
        return;
    }

    currentUser = user;
    updateAuthControls();
    if (loadedAccountId === user.id) return;
    try {
        await loadAccountData(user);
    } catch (error) {
        console.error('Could not load Supabase account data:', error);
        showToast(`Could not load your cloud data: ${error.message}`, 'error');
    }
}

function closeAuthModal() {
    authModal.classList.add('hidden');
}

function getAuthRedirectUrl() {
    if (window.location.protocol === 'file:') {
        showToast('Open TabVault through localhost or its deployed URL to sign in.', 'error');
        return null;
    }
    if (['localhost', '127.0.0.1'].includes(window.location.hostname)) {
        return `${window.location.origin}${window.location.pathname}`;
    }
    return window.TABVAULT_SUPABASE_CONFIG.siteUrl;
}

accountButton.addEventListener('click', () => {
    if (!currentUser) authModal.classList.remove('hidden');
});
$('closeAuthModal').addEventListener('click', closeAuthModal);
$('googleSignInButton').addEventListener('click', async () => {
    const redirectTo = getAuthRedirectUrl();
    if (!redirectTo) return;
    try {
        const { error } = await supabaseClient.auth.signInWithOAuth({
            provider: 'google',
            options: { redirectTo }
        });
        if (error) showToast(`Google sign-in failed: ${error.message}`, 'error');
    } catch (error) {
        showToast(`Google sign-in failed: ${error.message}`, 'error');
    }
});
const emailPasswordForm = $('emailPasswordForm');
const authEmailInput = $('authEmail');
const authPasswordInput = $('authPassword');

emailPasswordForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('passwordSignInButton');
    button.disabled = true;
    try {
        const { error } = await supabaseClient.auth.signInWithPassword({
            email: authEmailInput.value.trim(),
            password: authPasswordInput.value
        });
        if (error) {
            showToast(`Sign-in failed: ${error.message}`, 'error');
            return;
        }
        closeAuthModal();
        showToast('Signed in successfully.');
    } catch (error) {
        showToast(`Sign-in failed: ${error.message}`, 'error');
    } finally {
        button.disabled = false;
    }
});

$('passwordSignUpButton').addEventListener('click', async () => {
    if (!emailPasswordForm.reportValidity()) return;
    const redirectTo = getAuthRedirectUrl();
    if (!redirectTo) return;
    const button = $('passwordSignUpButton');
    button.disabled = true;
    try {
        const { data, error } = await supabaseClient.auth.signUp({
            email: authEmailInput.value.trim(),
            password: authPasswordInput.value,
            options: { emailRedirectTo: redirectTo }
        });
        if (error) {
            showToast(`Account creation failed: ${error.message}`, 'error');
            return;
        }
        if (data.session) {
            closeAuthModal();
            showToast('Account created successfully.');
        } else {
            closeAuthModal();
            showToast('Check your email to confirm your account.');
        }
    } catch (error) {
        showToast(`Account creation failed: ${error.message}`, 'error');
    } finally {
        button.disabled = false;
    }
});

$('magicLinkButton').addEventListener('click', async () => {
    if (!authEmailInput.checkValidity() || !authEmailInput.value.trim()) {
        authEmailInput.reportValidity();
        return;
    }
    const redirectTo = getAuthRedirectUrl();
    if (!redirectTo) return;
    const button = $('magicLinkButton');
    button.disabled = true;
    try {
        const { error } = await supabaseClient.auth.signInWithOtp({
            email: authEmailInput.value.trim(),
            options: { emailRedirectTo: redirectTo }
        });
        if (error) {
            showToast(`Could not send sign-in link: ${error.message}`, 'error');
            return;
        }
        closeAuthModal();
        showToast('Check your email for the sign-in link.');
    } catch (error) {
        showToast(`Could not send sign-in link: ${error.message}`, 'error');
    } finally {
        button.disabled = false;
    }
});
signOutButton.addEventListener('click', async () => {
    try {
        const { error } = await supabaseClient.auth.signOut();
        if (error) showToast(`Sign out failed: ${error.message}`, 'error');
    } catch (error) {
        showToast(`Sign out failed: ${error.message}`, 'error');
    }
});

const themePreferences = ['system', 'light', 'dark'];
function applyThemePreference(preference) {
    const systemPrefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const theme = preference === 'system'
        ? (systemPrefersDark ? 'dark' : 'light')
        : preference;
    const icon = preference === 'system' ? 'monitor' : preference === 'dark' ? 'moon' : 'sun';

    document.documentElement.dataset.themePreference = preference;
    document.documentElement.dataset.theme = theme;
    themeToggle.title = `Theme: ${preference.charAt(0).toUpperCase()}${preference.slice(1)}`;
    themeToggle.setAttribute('aria-label', themeToggle.title);
    themeToggle.innerHTML = `<i data-lucide="${icon}" class="w-5 h-5"></i>`;
    lucide.createIcons();
}

themeToggle.addEventListener('click', () => {
    const currentPreference = document.documentElement.dataset.themePreference || 'system';
    const currentIndex = themePreferences.indexOf(currentPreference);
    const nextPreference = themePreferences[(currentIndex + 1) % themePreferences.length];
    localStorage.setItem('tv_theme', nextPreference);
    applyThemePreference(nextPreference);
});

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if ((document.documentElement.dataset.themePreference || 'system') === 'system') {
        applyThemePreference('system');
    }
});

function showToast(message, type = 'success') {
    const toast = $('toast');
    const toastIcon = $('toastIcon');
    $('toastMsg').textContent = message;
    toastIcon.setAttribute('data-lucide', type === 'error' ? 'alert-circle' : 'check-circle');
    toastIcon.className = `w-5 h-5 ${type === 'error' ? 'text-rose-400' : 'text-emerald-400'}`;
    lucide.createIcons();
    toast.classList.remove('translate-y-20', 'opacity-0');
    setTimeout(() => toast.classList.add('translate-y-20', 'opacity-0'), 2500);
}

function escapeHtml(value) {
    return (value || '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
    }[char]));
}

function getFaviconUrl(url) {
    try { return `https://www.google.com/s2/favicons?domain=${new URL(url).hostname}&sz=64`; }
    catch { return ''; }
}

function renderCategories() {
    const starredCategory = {
        id: 'starred',
        name: 'Starred',
        icon: 'star',
        count: state.bookmarks.filter(bookmark => bookmark.isFavorite).length
    };
    const categories = [starredCategory, ...state.categories];
    categoryList.innerHTML = categories.map(category => {
        const active = state.activeCategory === category.id;
        const count = category.id === 'all'
            ? state.bookmarks.length
            : category.id === 'starred'
                ? category.count
                : state.bookmarks.filter(bookmark => bookmark.category === category.id).length;
        return `<button onclick="selectCategory('${category.id}')" class="w-full flex items-center justify-between px-3 py-2 rounded-xl text-sm font-medium transition ${active ? 'bg-indigo-600/15 text-indigo-400 border border-indigo-500/20' : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'}">
            <div class="flex items-center gap-2.5"><i data-lucide="${escapeHtml(category.icon || 'folder')}" class="w-4 h-4"></i><span>${escapeHtml(category.name)}</span></div>
            <span class="text-xs px-2 py-0.5 rounded-full ${active ? 'bg-indigo-500/20 text-indigo-300' : 'bg-slate-800 text-slate-500'}">${count}</span>
        </button>`;
    }).join('');
    lucide.createIcons();
}

function renderTags() {
    const tags = [...new Set(state.bookmarks.flatMap(bookmark => bookmark.tags || []))];
    tagCloud.innerHTML = tags.length
        ? tags.map(tag => `<button onclick="selectTag('${escapeHtml(tag)}')" class="text-xs px-2.5 py-1 rounded-lg border transition ${state.activeTag === tag ? 'bg-indigo-600 text-white border-indigo-500' : 'bg-slate-800/80 border-slate-700/60 text-slate-400 hover:text-slate-200 hover:border-slate-600'}">#${escapeHtml(tag)}</button>`).join('')
        : '<span class="text-xs text-slate-600 italic">No tags added yet</span>';
}

function renderCategoryOptions() {
    bookmarkCategoryInput.innerHTML = state.categories
        .filter(category => category.id !== 'all')
        .map(category => `<option value="${escapeHtml(category.id)}">${escapeHtml(category.name)}</option>`).join('');
}

function renderBookmarks() {
    const query = state.searchQuery.trim();
    const canReorder = state.activeCategory !== 'all' &&
        state.activeCategory !== 'starred' &&
        !query &&
        !state.activeTag;
    const matchingBookmarkIds = query
        ? new Set(bookmarkSearchIndex.search(query).map(result => result.item.id))
        : null;
    const filtered = state.bookmarks.filter(bookmark => {
        const matchesCategory = state.activeCategory === 'all' ||
            (state.activeCategory === 'starred' ? bookmark.isFavorite : bookmark.category === state.activeCategory);
        const matchesTag = !state.activeTag || (bookmark.tags || []).includes(state.activeTag);
        const matchesSearch = !matchingBookmarkIds || matchingBookmarkIds.has(bookmark.id);
        return matchesCategory && matchesTag && matchesSearch;
    });

    const category = state.activeCategory === 'starred'
        ? { name: 'Starred' }
        : state.categories.find(item => item.id === state.activeCategory);
    currentCategoryTitle.textContent = category ? category.name : 'Bookmarks';
    bookmarkCount.textContent = filtered.length;
    activeTagFilter.classList.toggle('hidden', !state.activeTag);
    activeTagFilter.classList.toggle('flex', Boolean(state.activeTag));
    if (state.activeTag) activeTagName.textContent = `#${state.activeTag}`;

    emptyState.classList.toggle('hidden', filtered.length > 0);
    emptyState.classList.toggle('flex', filtered.length === 0);
    const showExistingBookmarkAction = state.activeCategory !== 'all' &&
        state.activeCategory !== 'starred' &&
        !state.searchQuery.trim();
    emptyAddExistingBtn.classList.toggle('hidden', !showExistingBookmarkAction);
    if (showExistingBookmarkAction) {
        emptyAddExistingBtn.innerHTML = `<i data-lucide="folder-plus" class="w-3.5 h-3.5 inline-block mr-1"></i>Add Existing to ${escapeHtml(category ? category.name : 'Folder')}`;
    }
    bookmarksGrid.innerHTML = filtered.map(bookmark => {
        const favicon = getFaviconUrl(bookmark.url);
        const tags = (bookmark.tags || []).map(tag => `<span class="text-[10px] bg-slate-800 text-slate-400 px-2 py-0.5 rounded-md border border-slate-700/40">#${escapeHtml(tag)}</span>`).join('');
        return `<div class="bookmark-card group bg-slate-900/60 border border-slate-800 hover:border-slate-700 rounded-2xl p-4 transition-all duration-200 hover:shadow-xl hover:shadow-indigo-500/5 flex flex-col justify-between relative ${canReorder ? 'is-reorderable' : ''}" ${canReorder ? `draggable="true" data-bookmark-id="${escapeHtml(String(bookmark.id))}"` : ''}>
            <div><div class="flex items-start justify-between gap-3 mb-2"><div class="flex items-center gap-3 overflow-hidden">
                <div class="w-9 h-9 rounded-xl bg-slate-800 border border-slate-700/60 flex items-center justify-center shrink-0 overflow-hidden"><img src="${favicon}" alt="" class="w-5 h-5 object-contain"></div>
                <div class="truncate"><h3 class="font-semibold text-slate-100 group-hover:text-indigo-400 transition truncate text-sm">${escapeHtml(bookmark.title)}</h3>
                    <a href="${escapeHtml(bookmark.url)}" target="_blank" class="text-xs text-slate-400 hover:underline truncate block">${escapeHtml(bookmark.url.replace(/^https?:\/\//, ''))}</a></div>
            </div><div class="flex items-center gap-1 shrink-0">
                ${canReorder ? '<span class="bookmark-drag-handle" title="Drag to reorder" aria-label="Drag to reorder"><i data-lucide="grip-vertical" class="w-4 h-4"></i></span>' : ''}
                <div class="opacity-0 group-hover:opacity-100 transition flex items-center gap-1">
                <button onclick="moveBookmark('${bookmark.id}')" title="Move to folder" class="p-1.5 text-slate-400 hover:text-indigo-400 rounded-lg hover:bg-slate-800"><i data-lucide="folder-input" class="w-3.5 h-3.5"></i></button>
                <button onclick="toggleFavorite('${bookmark.id}')" title="${bookmark.isFavorite ? 'Remove from starred' : 'Add to starred'}" class="p-1.5 ${bookmark.isFavorite ? 'text-amber-400' : 'text-slate-400'} hover:text-amber-300 rounded-lg hover:bg-slate-800"><i data-lucide="star" class="w-3.5 h-3.5 ${bookmark.isFavorite ? 'fill-amber-400' : ''}"></i></button>
                <button onclick="editBookmark('${bookmark.id}')" title="Edit" class="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"><i data-lucide="edit-3" class="w-3.5 h-3.5"></i></button>
                <button onclick="deleteBookmark('${bookmark.id}')" title="Delete" class="p-1.5 text-slate-400 hover:text-rose-400 rounded-lg hover:bg-slate-800"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
                </div>
            </div></div>${bookmark.notes ? `<p class="text-xs text-slate-400 mb-3 line-clamp-2 bg-slate-800/30 p-2 rounded-lg border border-slate-800/50">${escapeHtml(bookmark.notes)}</p>` : ''}</div>
            <div>${tags ? `<div class="flex flex-wrap gap-1 mb-3">${tags}</div>` : ''}<div class="pt-2 border-t border-slate-800/60 flex items-center justify-between text-xs text-slate-500">
                <span class="capitalize">${escapeHtml(state.categories.find(category => category.id === bookmark.category)?.name || bookmark.category)}</span><div class="flex items-center gap-2"><button onclick="copyToClipboard('${escapeHtml(bookmark.url)}')" class="hover:text-slate-300 flex items-center gap-1"><i data-lucide="copy" class="w-3.5 h-3.5"></i> Copy</button>
                <a href="${escapeHtml(bookmark.url)}" target="_blank" class="text-indigo-400 hover:text-indigo-300 font-medium flex items-center gap-1">Open <i data-lucide="external-link" class="w-3.5 h-3.5"></i></a></div></div></div>
        </div>`;
    }).join('');
    lucide.createIcons();
    if (canReorder) setupBookmarkDragAndDrop();
}

function setupBookmarkDragAndDrop() {
    let draggedCard = null;
    const cards = [...bookmarksGrid.querySelectorAll('.bookmark-card.is-reorderable')];

    cards.forEach(card => {
        card.addEventListener('dragstart', event => {
            draggedCard = card;
            card.classList.add('bookmark-card-dragging');
            bookmarksGrid.classList.add('bookmark-grid-dragging');
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', card.dataset.bookmarkId);
        });

        card.addEventListener('dragover', event => {
            event.preventDefault();
            if (!draggedCard || draggedCard === card) return;
            event.dataTransfer.dropEffect = 'move';
            const bounds = card.getBoundingClientRect();
            const insertAfter = event.clientY > bounds.top + bounds.height / 2;
            if (insertAfter) card.after(draggedCard);
            else card.before(draggedCard);
        });

        card.addEventListener('drop', event => {
            event.preventDefault();
            saveBookmarkOrderFromDom();
        });

        card.addEventListener('dragend', () => {
            if (draggedCard) draggedCard.classList.remove('bookmark-card-dragging');
            bookmarksGrid.classList.remove('bookmark-grid-dragging');
            saveBookmarkOrderFromDom();
            draggedCard = null;
        });
    });
}

function saveBookmarkOrderFromDom() {
    const orderedIds = [...bookmarksGrid.querySelectorAll('.bookmark-card[data-bookmark-id]')]
        .map(card => card.dataset.bookmarkId);
    if (orderedIds.length < 2) return;

    const orderedBookmarks = orderedIds
        .map(id => state.bookmarks.find(bookmark => String(bookmark.id) === id))
        .filter(Boolean);
    let nextBookmarkIndex = 0;
    state.bookmarks = state.bookmarks.map(bookmark => {
        const isCurrentCategory = state.activeCategory !== 'all' &&
            state.activeCategory !== 'starred' &&
            bookmark.category === state.activeCategory;
        return isCurrentCategory ? orderedBookmarks[nextBookmarkIndex++] : bookmark;
    });
    saveToStorage();
}

window.selectCategory = category => { state.activeCategory = category; renderCategories(); renderBookmarks(); };
window.selectTag = tag => { state.activeTag = state.activeTag === tag ? null : tag; renderTags(); renderBookmarks(); };
window.copyToClipboard = text => { const textarea = document.createElement('textarea'); textarea.value = text; document.body.appendChild(textarea); textarea.select(); document.execCommand('copy'); textarea.remove(); showToast('URL copied to clipboard!'); };
window.toggleFavorite = id => {
    const bookmark = state.bookmarks.find(item => item.id === id);
    if (!bookmark) return;
    bookmark.isFavorite = !bookmark.isFavorite;
    saveToStorage();
    renderBookmarks();
    renderCategories();
};
function closeDeleteBookmarkModal() {
    deleteBookmarkModal.classList.add('hidden');
    pendingDeleteBookmark = null;
    deleteBookmarkConfirmation.value = '';
    confirmDeleteBookmark.disabled = true;
}

window.deleteBookmark = id => {
    const bookmark = state.bookmarks.find(item => item.id === id);
    if (!bookmark) return;

    pendingDeleteBookmark = bookmark;
    deleteBookmarkWarning.textContent = `Are you sure you want to delete '${bookmark.title}'? This action cannot be undone.`;
    deleteBookmarkTitleLabel.textContent = bookmark.title;
    deleteBookmarkConfirmation.value = '';
    confirmDeleteBookmark.disabled = true;
    deleteBookmarkModal.classList.remove('hidden');
    deleteBookmarkConfirmation.focus();
    lucide.createIcons();
};

deleteBookmarkConfirmation.addEventListener('input', () => {
    confirmDeleteBookmark.disabled = !pendingDeleteBookmark ||
        deleteBookmarkConfirmation.value !== pendingDeleteBookmark.title;
});

$('closeDeleteBookmarkModal').addEventListener('click', closeDeleteBookmarkModal);
$('cancelDeleteBookmark').addEventListener('click', closeDeleteBookmarkModal);
confirmDeleteBookmark.addEventListener('click', () => {
    if (!pendingDeleteBookmark || deleteBookmarkConfirmation.value !== pendingDeleteBookmark.title) return;

    state.bookmarks = state.bookmarks.filter(bookmark => bookmark.id !== pendingDeleteBookmark.id);
    rebuildSearchIndex();
    saveToStorage();
    renderBookmarks();
    renderCategories();
    renderTags();
    closeDeleteBookmarkModal();
    showToast('Bookmark removed');
});

window.moveBookmark = id => {
    const bookmark = state.bookmarks.find(item => item.id === id);
    const folders = state.categories.filter(category => category.id !== 'all');
    if (!bookmark || folders.length === 0) return showToast('Create a folder first', 'error');

    const folderOptions = folders.map((folder, index) => `${index + 1}. ${folder.name}`).join('\n');
    const selection = prompt(`Move "${bookmark.title}" to a folder:\n\n${folderOptions}\n\nEnter a folder number or name:`);
    if (!selection || !selection.trim()) return;

    const value = selection.trim();
    const folder = /^\d+$/.test(value)
        ? folders[Number(value) - 1]
        : folders.find(item => item.name.toLowerCase() === value.toLowerCase());
    if (!folder) return showToast('Folder not found', 'error');

    bookmark.category = folder.id;
    saveToStorage();
    renderBookmarks();
    renderCategories();
    showToast(`Bookmark moved to ${folder.name}`);
};
window.editBookmark = id => {
    const bookmark = state.bookmarks.find(item => item.id === id);
    if (!bookmark) return;
    modalTitle.textContent = 'Edit Bookmark';
    bookmarkIdInput.value = bookmark.id; bookmarkUrlInput.value = bookmark.url; bookmarkTitleInput.value = bookmark.title;
    bookmarkCategoryInput.value = bookmark.category; bookmarkTagsInput.value = (bookmark.tags || []).join(', '); bookmarkNotesInput.value = bookmark.notes || '';
    bookmarkModal.classList.remove('hidden');
};

bookmarkUrlInput.addEventListener('blur', () => {
    if (bookmarkUrlInput.value.trim() && !bookmarkTitleInput.value) {
        try { bookmarkTitleInput.value = new URL(bookmarkUrlInput.value).hostname.replace('www.', '').split('.')[0]; }
        catch {}
    }
});

$('addBookmarkBtn').addEventListener('click', () => {
    modalTitle.textContent = 'Add New Bookmark'; bookmarkForm.reset(); bookmarkIdInput.value = '';
    bookmarkCategoryInput.value = state.activeCategory !== 'all' && state.activeCategory !== 'starred' ? state.activeCategory : state.categories[1].id;
    bookmarkModal.classList.remove('hidden');
});
$('emptyAddBtn').addEventListener('click', () => $('addBookmarkBtn').click());
function closeExistingBookmarksModal() {
    existingBookmarksModal.classList.add('hidden');
}

function openExistingBookmarksModal() {
    const folder = state.categories.find(category => category.id === state.activeCategory);
    if (!folder) return;

    existingBookmarkSelection = new Set();
    existingBookmarksFolderName.textContent = `Choose bookmarks to move into "${folder.name}".`;
    existingBookmarksSearch.value = '';
    updateExistingBookmarksSelectionCount();
    renderExistingBookmarks(folder.id, '');
    existingBookmarksModal.classList.remove('hidden');
    lucide.createIcons();
}

function renderExistingBookmarks(folderId, query) {
    const normalizedQuery = query.trim().toLowerCase();
    const availableBookmarks = state.bookmarks
        .filter(bookmark => bookmark.category !== folderId)
        .filter(bookmark => !normalizedQuery ||
            bookmark.title.toLowerCase().includes(normalizedQuery) ||
            bookmark.url.toLowerCase().includes(normalizedQuery) ||
            (bookmark.tags || []).some(tag => tag.toLowerCase().includes(normalizedQuery)));

    existingBookmarksList.innerHTML = availableBookmarks.length
        ? availableBookmarks.map(bookmark => `
            <label class="bookmark-selection-item">
                <input type="checkbox" value="${escapeHtml(String(bookmark.id))}" class="existing-bookmark-checkbox bookmark-selection-checkbox" ${existingBookmarkSelection.has(String(bookmark.id)) ? 'checked' : ''}>
                <img class="bookmark-selection-favicon" src="${escapeHtml(getFaviconUrl(bookmark.url))}" alt="" onerror="this.style.visibility='hidden'">
                <span class="min-w-0">
                    <span class="block text-sm font-medium text-slate-200 truncate">${escapeHtml(bookmark.title)}</span>
                    <span class="block text-xs text-slate-500 truncate mt-0.5">${escapeHtml(bookmark.url.replace(/^https?:\/\//, ''))}</span>
                </span>
            </label>
        `).join('')
        : `<p class="text-sm text-slate-500 py-4">${normalizedQuery ? 'No bookmarks match your search.' : 'All existing bookmarks are already in this folder.'}</p>`;
    lucide.createIcons();
    updateExistingBookmarksSelectionCount();
}

function updateExistingBookmarksSelectionCount() {
    const count = existingBookmarkSelection.size;
    existingBookmarksSelectionCount.textContent = `${count} selected`;
}

emptyAddExistingBtn.addEventListener('click', openExistingBookmarksModal);
existingBookmarksSearch.addEventListener('input', event => {
    renderExistingBookmarks(state.activeCategory, event.target.value);
});
existingBookmarksList.addEventListener('change', event => {
    if (!event.target.classList.contains('existing-bookmark-checkbox')) return;
    const id = event.target.value;
    if (event.target.checked) existingBookmarkSelection.add(id);
    else existingBookmarkSelection.delete(id);
    updateExistingBookmarksSelectionCount();
});
$('closeExistingBookmarksModal').addEventListener('click', closeExistingBookmarksModal);
$('cancelExistingBookmarks').addEventListener('click', closeExistingBookmarksModal);
$('saveExistingBookmarks').addEventListener('click', () => {
    const folder = state.categories.find(category => category.id === state.activeCategory);
    const selectedIds = [...existingBookmarkSelection];
    if (!folder || selectedIds.length === 0) return showToast('Select at least one bookmark', 'error');

    state.bookmarks.forEach(bookmark => {
        if (selectedIds.includes(String(bookmark.id))) bookmark.category = folder.id;
    });
    saveToStorage();
    closeExistingBookmarksModal();
    renderBookmarks();
    renderCategories();
    showToast(`${selectedIds.length} bookmark${selectedIds.length === 1 ? '' : 's'} added to ${folder.name}`);
});
const closeModal = () => bookmarkModal.classList.add('hidden');
$('closeBookmarkModal').addEventListener('click', closeModal);
$('cancelBookmarkModal').addEventListener('click', closeModal);

bookmarkForm.addEventListener('submit', event => {
    event.preventDefault();
    const url = /^https?:\/\//i.test(bookmarkUrlInput.value.trim()) ? bookmarkUrlInput.value.trim() : `https://${bookmarkUrlInput.value.trim()}`;
    const id = bookmarkIdInput.value || Date.now().toString();
    const existingBookmark = state.bookmarks.find(item => item.id === id);
    const bookmark = { id, title: bookmarkTitleInput.value.trim(), url, category: bookmarkCategoryInput.value, tags: bookmarkTagsInput.value.split(',').map(tag => tag.trim().toLowerCase()).filter(Boolean), notes: bookmarkNotesInput.value.trim(), isFavorite: existingBookmark?.isFavorite === true, createdAt: existingBookmark?.createdAt || Date.now() };
    const index = state.bookmarks.findIndex(item => item.id === id);
    if (index >= 0) { state.bookmarks[index] = bookmark; showToast('Bookmark updated!'); }
    else { state.bookmarks.unshift(bookmark); showToast('Bookmark added successfully!'); }
    rebuildSearchIndex(); saveToStorage(); closeModal(); renderBookmarks(); renderCategories(); renderTags();
});

$('addCategoryBtn').addEventListener('click', () => {
    const name = prompt('Enter new category name:');
    if (!name || !name.trim()) return;
    const normalizedName = name.trim();
    if (state.categories.some(category => category.name.toLowerCase() === normalizedName.toLowerCase())) {
        return showToast('Folder already exists!', 'error');
    }
    getCategoryId(normalizedName);
    saveToStorage();
    renderCategoryOptions();
    renderCategories();
    showToast('Folder created!');
});
$('searchInput').addEventListener('input', event => { state.searchQuery = event.target.value; renderBookmarks(); });
$('clearTagBtn').addEventListener('click', () => { state.activeTag = null; renderTags(); renderBookmarks(); });
$('exportBtn').addEventListener('click', () => {
    downloadJson(state, `tabvault_backup_${new Date().toISOString().slice(0, 10)}.json`);
    showToast('Bookmarks exported!');
});

function downloadJson(data, filename) {
    const anchor = document.createElement('a');
    anchor.href = `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(data, null, 2))}`;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
}

function closeExportFolderModal() {
    exportFolderModal.classList.add('hidden');
}

function renderExportFolderOptions() {
    exportFolderSelect.innerHTML = state.categories
        .filter(category => category.id !== 'all')
        .map(category => `<option value="${escapeHtml(category.id)}">${escapeHtml(category.name)}</option>`)
        .join('');
}

$('exportFolderBtn').addEventListener('click', () => {
    renderExportFolderOptions();
    const currentFolder = state.categories.some(category => category.id === state.activeCategory)
        ? state.activeCategory
        : state.categories.find(category => category.id !== 'all')?.id;
    if (currentFolder) exportFolderSelect.value = currentFolder;
    exportFolderModal.classList.remove('hidden');
    lucide.createIcons();
});
$('closeExportFolderModal').addEventListener('click', closeExportFolderModal);
$('cancelExportFolder').addEventListener('click', closeExportFolderModal);
$('confirmExportFolder').addEventListener('click', () => {
    const folder = state.categories.find(category => category.id === exportFolderSelect.value);
    if (!folder) return showToast('No folder available to export', 'error');

    const folderBookmarks = state.bookmarks.filter(bookmark => bookmark.category === folder.id);
    const exportData = {
        categories: [folder],
        bookmarks: folderBookmarks,
        exportedAt: new Date().toISOString()
    };
    downloadJson(exportData, `tabvault_${folder.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'folder'}_${new Date().toISOString().slice(0, 10)}.json`);
    closeExportFolderModal();
    showToast(`${folderBookmarks.length} bookmark${folderBookmarks.length === 1 ? '' : 's'} exported from ${folder.name}`);
});

function getBookmarkFolder(anchor) {
    const list = anchor.closest('dl');
    let sibling = list ? list.previousElementSibling : null;

    while (sibling) {
        const heading = sibling.matches('h3') ? sibling : sibling.querySelector('h3');
        if (heading) return heading.textContent.trim();
        sibling = sibling.previousElementSibling;
    }

    return '';
}

function getCategoryId(name) {
    const normalizedName = name.trim();
    const existingCategory = state.categories.find(category =>
        category.name.toLowerCase() === normalizedName.toLowerCase()
    );
    if (existingCategory) return existingCategory.id;

    const baseId = normalizedName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'imported';
    let id = baseId;
    let suffix = 2;
    while (state.categories.some(category => category.id === id)) {
        id = `${baseId}-${suffix}`;
        suffix += 1;
    }

    state.categories.push({ id, name: normalizedName, icon: 'folder' });
    return id;
}

function parseHtmlBookmarks(html) {
    const document = new DOMParser().parseFromString(html, 'text/html');
    const fallbackCategory = state.categories.find(category => category.id !== 'all') || state.categories[0];
    const imported = [...document.querySelectorAll('a[href]')].map((anchor, index) => {
        const url = anchor.getAttribute('href').trim();
        if (!/^https?:\/\//i.test(url)) return null;

        const folder = getBookmarkFolder(anchor);
        const tags = (anchor.getAttribute('tags') || '')
            .split(',')
            .map(tag => tag.trim().toLowerCase())
            .filter(Boolean);
        const addDate = Number(anchor.getAttribute('add_date'));

        return {
            id: `${Date.now()}-${index}`,
            title: anchor.textContent.trim() || url,
            url,
            category: folder ? getCategoryId(folder) : fallbackCategory.id,
            tags,
            notes: '',
            isFavorite: false,
            createdAt: Number.isFinite(addDate) && addDate > 0 ? addDate * 1000 : Date.now()
        };
    }).filter(Boolean);

    return imported;
}

$('importInput').addEventListener('change', event => {
    const file = event.target.files[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = loadEvent => {
        try {
            const isHtml = /\.(html?|htm)$/i.test(file.name);
            let importedBookmarks;

            if (isHtml) {
                importedBookmarks = parseHtmlBookmarks(loadEvent.target.result);
            } else {
                const imported = JSON.parse(loadEvent.target.result);
                if (!Array.isArray(imported.bookmarks)) return showToast('Invalid JSON structure', 'error');
                importedBookmarks = imported.bookmarks;
                if (imported.categories) state.categories = imported.categories;
            }

            if (importedBookmarks.length === 0) return showToast('No bookmarks found in file', 'error');
            state.bookmarks = importedBookmarks.map(bookmark => ({
                ...bookmark,
                isFavorite: bookmark.isFavorite === true
            }));
            rebuildSearchIndex();
            saveToStorage(); renderCategoryOptions(); renderCategories(); renderTags(); renderBookmarks(); showToast('Import successful!');
        } catch { showToast(`Failed to parse ${file.name.toLowerCase().endsWith('.html') || file.name.toLowerCase().endsWith('.htm') ? 'HTML' : 'JSON'} file`, 'error'); }
    };
    reader.readAsText(file);
    event.target.value = '';
});

window.onload = async () => {
    applyThemePreference(document.documentElement.dataset.themePreference || 'system');
    renderCategoryOptions();
    renderCategories();
    renderTags();
    renderBookmarks();
    updateAuthControls();

    try {
        const { data, error } = await supabaseClient.auth.getSession();
        if (error) throw error;
        await handleAuthSession(data.session);
    } catch (error) {
        console.error('Supabase initialization failed:', error);
        showToast(`Could not connect to Supabase: ${error.message}`, 'error');
    }

    supabaseClient.auth.onAuthStateChange((_event, session) => {
        window.setTimeout(() => {
            handleAuthSession(session).catch(error => {
                console.error('Supabase authentication update failed:', error);
                showToast('Could not load your account data.', 'error');
            });
        }, 0);
    });
};
