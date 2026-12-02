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

const skillButtons = [...document.querySelectorAll('[data-copy-skill]')];
if (skillButtons.length) {
    const english = document.documentElement.lang === 'en';
    const feedback = document.getElementById('skill-copy-feedback');
    let prompt;
    const notify = message => showCopyFeedback(feedback, message);
    const failure = english ? 'Could not load the Agent Skill. Please try again.' : '暂时无法读取 Agent Skill，请重试。';
    const loadPrompt = async () => {
        const response = await fetch(skillButtons[0].dataset.copySkill, { cache: 'no-cache' });
        if (!response.ok) throw new Error('Could not load Agent Skill');
        const skill = new DOMParser().parseFromString(await response.text(), 'text/html');
        const text = skill.getElementById('agent-prompt')?.value.trim();
        if (!text) throw new Error('Missing Agent Skill prompt');
        return text;
    };
    let pending = loadPrompt().then(text => { prompt = text; }).catch(() => {});
    for (const button of skillButtons) {
        button.addEventListener('click', async () => {
            if (!prompt) {
                await pending;
                if (!prompt) {
                    pending = loadPrompt().then(text => { prompt = text; }).catch(() => {});
                    await pending;
                }
            }
            if (!prompt) return notify(failure);
            const copied = await copyText(prompt);
            if (copied) button.focus();
            notify(copied
                ? (english ? 'Agent Skill copied.' : '已复制 Agent Skill。')
                : (english ? 'Clipboard access is unavailable. Tap to try again.' : '剪贴板暂不可用，请再点一次。'));
        });
    }
}
