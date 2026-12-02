async function copyText(text, field) {
    if (navigator.clipboard && window.isSecureContext) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {}
    }

    const input = field ?? document.createElement('textarea');
    if (!field) {
        input.value = text;
        input.readOnly = true;
        input.className = 'copy-buffer';
        document.body.append(input);
    }
    input.focus();
    input.select();
    input.setSelectionRange(0, text.length);
    try {
        return document.execCommand('copy');
    } catch {
        return false;
    } finally {
        if (!field) input.remove();
    }
}

let hideFeedback;
function showCopyFeedback(status, message) {
    status.textContent = message;
    if (!status.classList.contains('copy-toast')) return;
    status.hidden = false;
    clearTimeout(hideFeedback);
    hideFeedback = setTimeout(() => { status.hidden = true; }, 3500);
}

for (const button of document.querySelectorAll('[data-copy]')) {
    const english = document.documentElement.lang === 'en';
    button.addEventListener('click', async () => {
        const target = document.getElementById(button.dataset.copy);
        const status = document.getElementById(button.dataset.copyStatus);
        const field = target instanceof HTMLTextAreaElement ? target : null;
        const text = (field?.value ?? target.textContent).trim();
        const copied = await copyText(text, field);
        if (copied) button.focus();
        showCopyFeedback(status, english
            ? (copied ? 'Copied to clipboard.' : 'Automatic copy failed. Select and copy the text manually.')
            : (copied ? '已复制到剪贴板。' : '无法自动复制，请再点一次。'));
    });
}
