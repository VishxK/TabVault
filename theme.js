(() => {
    const savedTheme = localStorage.getItem('tv_theme');
    const preference = ['system', 'light', 'dark'].includes(savedTheme) ? savedTheme : 'system';
    const systemPrefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.dataset.themePreference = preference;
    document.documentElement.dataset.theme = preference === 'system'
        ? (systemPrefersDark ? 'dark' : 'light')
        : preference;
})();
