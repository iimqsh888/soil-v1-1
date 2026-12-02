function copyDuringClick(text) {
    if (typeof document.execCommand !== 'function') return false;

    const input = document.createElement('textarea');
    input.value = text;
    input.readOnly = true;
    input.className = 'copy-buffer';
    document.body.append(input);

    let populated = false;
    const onCopy = event => {
        if (!event.clipboardData) return;
        event.clipboardData.setData('text/plain', text);
        event.preventDefault();
        populated = true;
    };
    document.addEventListener('copy', onCopy);
    try {
        input.focus({ preventScroll: true });
        input.select();
        input.setSelectionRange(0, text.length);
        return document.execCommand('copy') && populated;
    } catch {
        return false;
    } finally {
        document.removeEventListener('copy', onCopy);
        input.remove();
    }
}

async function copyText(text) {
    if (copyDuringClick(text)) return true;
    if (!window.isSecureContext || typeof navigator.clipboard?.writeText !== 'function') return false;
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return false;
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
        const copied = await copyText(text);
        if (copied) button.focus();
        showCopyFeedback(status, english
            ? (copied ? 'Copied to clipboard.' : 'Copy failed. Tap to retry.')
            : (copied ? '已复制到剪贴板。' : '无法自动复制，请再点一次。'));
    });
}
