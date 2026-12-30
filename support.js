(function () {
    if (window.__JEVEXA_SUPPORT_BOUND) return;
    window.__JEVEXA_SUPPORT_BOUND = true;
    const bindSafe = (target, type, handler, options) => {
        if (window.JEVEXA_SAFE_INTERACTION?.bind) {
            window.JEVEXA_SAFE_INTERACTION.bind(target, type, handler, options);
        } else {
            target?.addEventListener(type, handler, options?.listenerOptions);
        }
    };

    // Deterministic plan pricing: a question naming a plan plus price /
    // credits / cost / "how much" always answers with THAT plan's exact
    // price and credits first — never a generic Free-plan answer. Pure and
    // exposed on window so tests can load this browser file in a vm sandbox.
    const JEVEXA_PLAN_PRICING = [
        { key: 'free', name: 'Free', monthly: '$0', annual: null, credits: '100', creditNote: 'one-time welcome credits (no monthly reset)', engines: 'Jevexa Fast (1.0x)', seats: 3, reasoning: 'Instant & Low', search: null },
        { key: 'lite', name: 'Lite', monthly: '$5/mo', annual: '$48/yr', credits: '1,000', creditNote: 'credits/month', engines: 'Jevexa Fast (1.0x) & Jevexa Smart (2.5x)', seats: 5, reasoning: 'up to Medium', search: null },
        { key: 'pro', name: 'Pro', monthly: '$15/mo', annual: '$144/yr', credits: '3,500', creditNote: 'credits/month', engines: 'Jevexa Fast (1.0x), Jevexa Smart (2.5x) & Jevexa Deep (5.0x)', seats: 15, reasoning: 'up to High', search: 15 },
        { key: 'max', name: 'Max', monthly: '$29/mo', annual: '$278/yr', credits: '7,500', creditNote: 'credits/month', engines: 'Jevexa Fast (1.0x), Jevexa Smart (2.5x), Jevexa Deep (5.0x) & Jevexa Expert (8.0x)', seats: 50, reasoning: 'up to High', search: 50 },
        { key: 'ultra', name: 'Ultra', monthly: '$49/mo', annual: '$470/yr', credits: '15,000', creditNote: 'credits/month', engines: 'Jevexa Fast (1.0x), Jevexa Smart (2.5x), Jevexa Deep (5.0x) & Jevexa Expert (8.0x)', seats: 250, reasoning: 'up to Extended', search: 150 }
    ];

    function jevexaPlanPricingReply(userMessage) {
        const raw = String(userMessage || '').trim();
        const q = raw.toLowerCase();
        if (!raw) return null;
        // Refund/cancel questions keep their dedicated answer.
        if (/refund|cancel|money\s*back/.test(q)) return null;
        const hasPricingIntent = /price|pricing|cost|how\s+much|credits?|kitna|kitni|kitne|kharch|annual|yearly|per\s+(?:month|year)|\/mo|\/yr|include|includes|seats?|team|members?|reasoning|thinking|tiers?|web\s?search|search|uploads?|engines?|models?/.test(q);
        if (!hasPricingIntent) return null;

        const mentions = [];
        for (const plan of JEVEXA_PLAN_PRICING) {
            const match = new RegExp(`\\b${plan.key}\\b`).exec(q);
            if (match) mentions.push({ plan, index: match.index });
        }
        const boostMatch = /\bboost\b|top[ -]?up/.exec(q);
        if (boostMatch) mentions.push({ plan: { key: 'boost', name: 'Boost' }, index: boostMatch.index });
        if (!mentions.length) return null;
        mentions.sort((a, b) => a.index - b.index);

        const wantsAnnual = /annual|yearly|per\s+year|\/yr|\byear\b/.test(q);
        const romanUrdu = /\b(?:kya|kaise|kese|hai|hain|mujhe|batao|samjhao|kitna|kitni|kitne|kharch|mein)\b/.test(q);

        const lines = mentions.map(({ plan }) => {
            if (plan.key === 'boost') {
                return romanUrdu
                    ? '**Boost (one-time top-up):** Mini Boost $5 for 750 credits, Standard Boost $10 for 2,000 credits, Power Boost $25 for 5,500 credits. Boost credits account active rehne tak expire nahi hote, renew nahi hote aur plan features unlock nahi karte.'
                    : '**Boost (one-time top-up):** Mini Boost costs $5 for 750 credits, Standard Boost $10 for 2,000 credits, and Power Boost $25 for 5,500 credits. Boost credits never expire while your account is active, never renew, and do not unlock plan features.';
            }
            const seatsFact = plan.key === 'ultra'
                ? (romanUrdu ? 'Workspace roster entries: 250 (alag login accounts nahi; credits owner wallet mein rehte hain)' : 'Workspace roster entries: 250 (not separate login accounts; credits stay in the owner wallet)')
                : `Workspace roster entries: ${plan.seats} (not separate login accounts; credits stay in the owner wallet)`;
            const facts = romanUrdu
                ? `Engines: ${plan.engines}. Reasoning: ${plan.reasoning}. ${seatsFact}. ${plan.search ? `Live Web Search: ${plan.search}/day (+2 credits per search query (a reply may run several)).` : 'Live Web Search shamil nahi.'}`
                : `Engines: ${plan.engines}. Reasoning: ${plan.reasoning}. ${seatsFact}. ${plan.search ? `Live Web Search: ${plan.search}/day (+2 credits per search query (a reply may run several)).` : 'Live Web Search not included.'}`;
            if (plan.key === 'free') {
                return romanUrdu
                    ? `**Free Plan:** $0 — 100 one-time welcome credits (no monthly reset, koi card nahi chahiye). ${facts}`
                    : `**Free Plan:** $0 — 100 one-time welcome credits (no monthly reset, no card required). ${facts}`;
            }
            if (wantsAnnual) {
                return romanUrdu
                    ? `**${plan.name} Plan:** ${plan.annual} billed annually (monthly ${plan.monthly}) — ${plan.credits} ${plan.creditNote}. Credits annual billing par bhi har mahine granted/reset hote hain. ${facts}`
                    : `**${plan.name} Plan:** ${plan.annual} billed annually (or ${plan.monthly} monthly) — ${plan.credits} ${plan.creditNote}. Credits are granted and reset monthly, even on annual billing. ${facts}`;
            }
            return romanUrdu
                ? `**${plan.name} Plan:** ${plan.monthly} (annual ${plan.annual}) — ${plan.credits} ${plan.creditNote}, har mahine reset hote hain (annual billing par bhi). ${facts}`
                : `**${plan.name} Plan:** ${plan.monthly} (or ${plan.annual} billed annually) — ${plan.credits} ${plan.creditNote}, reset monthly including on annual billing. ${facts}`;
        });

        const footer = romanUrdu
            ? 'Details /pricing par dekhein.'
            : 'Compare plans at /pricing.';
        return `${lines.join('\n')}\n${footer}`;
    }
    window.JEVEXA_SUPPORT_PRICING_REPLY = jevexaPlanPricingReply;
    // Shared deterministic truth table (support-knowledge.mjs), bundled in
    // by scripts/build-assets.mjs. Same module the server uses, so known
    // facts (owner, pricing, refund, ...) answer instantly and identically
    // here — they can never be hallucinated. Image/webhook status is
    // env-gated server-side, so those questions still go to the server.
    function jevexaSupportKnowledgeReply(userMessage) {
        try {
            const knowledge = window.JEVEXA_SUPPORT_KNOWLEDGE;
            if (knowledge && typeof knowledge.supportDeterministicReply === 'function') {
                return knowledge.supportDeterministicReply(userMessage) || null;
            }
        } catch (error) { /* fall through to server / legacy fallback */ }
        return null;
    }
    window.JEVEXA_SUPPORT_KNOWLEDGE_REPLY = jevexaSupportKnowledgeReply;

    // r120 C-02: honest HTTP failure messages for /api/support/ai. The
    // status is never discarded and a generic local answer is never
    // presented as a successful live reply. Strings stay inline
    // English/Roman-Urdu like the rest of support.js (no dictionary).
    function jevexaSupportErrorMessage(status, result) {
        const serverError = typeof result?.error === 'string'
            ? result.error.trim().slice(0, 300)
            : (typeof result?.error?.message === 'string' ? result.error.message.trim().slice(0, 300) : '');
        if (status === 429) {
            return 'Support AI is busy right now (rate limited). Please wait 60 seconds, then tap Retry question.';
        }
        if (status === 400) {
            return serverError || 'That question could not be sent. Please shorten it (up to 1,200 characters) and try again.';
        }
        if (status === 413) {
            return 'That question is too long to send. Please shorten it and try again.';
        }
        if (status === 415) {
            return 'That question could not be sent in this format. Please type it as plain text and try again.';
        }
        if (status >= 500) {
            return 'Live support AI is temporarily unavailable. Please try again shortly, or click Talk to Human Agent for help.';
        }
        return serverError || 'Live support AI could not answer right now. Please try again, or click Talk to Human Agent for help.';
    }
    window.JEVEXA_SUPPORT_ERROR_MESSAGE = jevexaSupportErrorMessage;

    // r120 C-08: tone enum only, read from the same per-user chat
    // settings the main chat uses (jevexa_<id>_chat_settings). The
    // free-text aboutUser/responseStyle fields are NEVER sent to this
    // public endpoint. Guests have no per-user tone (global mirror is
    // appearance-only), so they send the neutral default.
    const JEVEXA_SUPPORT_TONES = ['default', 'friendly', 'concise', 'detailed', 'technical', 'professional', 'casual'];
    function jevexaSupportToneFor(userId) {
        try {
            if (!userId) return 'default';
            const parsed = JSON.parse(localStorage.getItem(`jevexa_${userId}_chat_settings`) || '{}');
            return JEVEXA_SUPPORT_TONES.includes(parsed?.tone) ? parsed.tone : 'default';
        } catch (_) { return 'default'; }
    }
    window.JEVEXA_SUPPORT_TONE_FOR = jevexaSupportToneFor;

    // r120 C-03: a deterministic reply is a real answer (known facts),
    // never mislabelled as a failure. Only when the server also sends
    // a generation reason do we surface that it used built-in guidance.
    function jevexaSupportGenerationNote(result) {
        // r122 C-03: never render the server's internal reason verbatim
        // (it can reveal Turnstile/provider state); generic note only.
        const mode = typeof result?.generation_mode === 'string' ? result.generation_mode : '';
        const reason = typeof result?.generation_reason === 'string' ? result.generation_reason : '';
        if (mode === 'deterministic' && reason && reason !== 'known_fact') {
            return 'Note: answered with built-in support guidance.';
        }
        return '';
    }
    window.JEVEXA_SUPPORT_GENERATION_NOTE = jevexaSupportGenerationNote;

    function initSupportModal() {
        const modal = document.getElementById('supportModal');
    const form = document.getElementById('supportTicketForm');
    const aiForm = document.getElementById('supportAiForm');
    const aiMessages = document.getElementById('supportAiMessages');
    const submitButton = document.getElementById('supportTicketSubmit');
    const status = document.getElementById('supportTicketStatus');
    const aiSend = document.getElementById('supportAiSend');
    const aiInput = document.getElementById('supportAiInput');
    const aiHistory = [];
    if (!modal || !form || !aiForm || !aiMessages) return;

    let returnFocus = null;
    let connectingTimer = null;
    // Self-contained visualViewport tracking: support modal must stay above
    // the mobile keyboard even on pages where credits.js never loaded.
    let supportViewportFrame = 0;
    function syncSupportViewport() {
        if (supportViewportFrame) return;
        supportViewportFrame = window.requestAnimationFrame(() => {
            supportViewportFrame = 0;
            const vv = window.visualViewport;
            const height = vv ? vv.height : window.innerHeight;
            const top = vv ? vv.offsetTop : 0;
            const left = vv ? vv.offsetLeft : 0;
            const width = vv ? vv.width : window.innerWidth;
            modal.style.setProperty('--support-vvh', `${Math.round(height)}px`);
            modal.style.setProperty('--support-vvh-top', `${Math.round(top)}px`);
            modal.style.setProperty('--support-vv-left', `${Math.round(left)}px`);
            modal.style.setProperty('--support-vv-width', `${Math.round(width)}px`);
            const keyboardInset = Math.max(0, window.innerHeight - height - top);
            modal.classList.toggle('support-keyboard-open', keyboardInset > 80);
        });
    }
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', syncSupportViewport, { passive: true });
        window.visualViewport.addEventListener('scroll', syncSupportViewport, { passive: true });
    }
    window.addEventListener('resize', syncSupportViewport, { passive: true });
    window.JEVEXA_SYNC_SUPPORT_VIEWPORT = syncSupportViewport;
    let aiBusy = false;
    let ticketBusy = false;

    function setTicketStatus(message, state) {
        if (!status) return;
        status.textContent = message;
        status.dataset.state = state;
    }

    async function getSession() {
        if (!window.JEVEXA_SUPABASE_READY || typeof supabaseClient === 'undefined' || !supabaseClient) return null;
        const { data, error } = await supabaseClient.auth.getSession();
        if (error) throw new Error('Could not confirm your sign-in. Please try again.');
        return data?.session || null;
    }

    async function prefillTicketForm() {
        try {
            const session = await getSession();
            if (!session) return;
            const user = session.user;
            const fullName = user.user_metadata?.full_name || user.user_metadata?.name || '';
            const nameInput = document.getElementById('supportName');
            const emailInput = document.getElementById('supportEmail');
            if (!nameInput.value) nameInput.value = fullName;
            if (!emailInput.value) emailInput.value = user.email || '';
        } catch (error) {
            console.info('Support form prefill is unavailable:', error.message);
        }
    }

    function openModal() {
        returnFocus = document.activeElement;
        modal.hidden = false;
        syncSupportViewport();
        document.getElementById('supportAiPhase').hidden = false;
        document.getElementById('supportHumanButton').hidden = false;
        document.getElementById('supportConnecting').hidden = true;
        document.getElementById('supportSuccess').hidden = true;
        form.hidden = true;
        setTicketStatus('', '');
        if (window.matchMedia('(pointer:fine)').matches) aiInput?.focus({preventScroll:true});
    }

    window.JEVEXA_SUPPORT_MODAL_OPEN = openModal;

    function closeModal() {
        if (connectingTimer !== null) {
            window.clearTimeout(connectingTimer);
            connectingTimer = null;
        }
        modal.hidden = true;
        returnFocus?.focus?.({ preventScroll: true });
    }

    function sanitizeSupportText(raw) {
        if (typeof window.JEVEXA_SANITIZE_MARKDOWN_TEXT === 'function') {
            raw = window.JEVEXA_SANITIZE_MARKDOWN_TEXT(raw, { keepHr: false });
        }
        let text = String(raw || '').replace(/\r\n?/g, '\n');
        text = text.replace(/\*{3}([^*\n]+?)\*{3}/g, '**$1**');
        text = text.replace(/^[ \t]*(?:\*{3,}|-{3,}|_{3,})[ \t]*$/gm, '');
        text = text.replace(/(^|\s)\*{3,}(?=\s|$)/gm, '$1');
        text = text.replace(/\*{3,}/g, '');
        text = text.replace(/^[ \t]*#{1,4}[ \t]+(.+)$/gm, '**$1**');
        text = text.replace(/^[ \t]*[-*][ \t]+/gm, '• ');
        // Join bold spans split across lines, then drop any unmatched **
        text = text.replace(/\*\*([^*]+?)\*\*/gs, (m, inner) => '**' + inner.replace(/\s*\n\s*/g, ' ') + '**');
        if ((text.match(/\*\*/g) || []).length % 2 === 1) text = text.replace(/\*\*/g, '');
        return text.replace(/\n{3,}/g, '\n\n').trim();
    }

    function appendFormattedSupportText(parent, text) {
        const cleanText = sanitizeSupportText(text);
        const lines = cleanText.split(/\n/);
        lines.forEach((line, lineIdx) => {
            if (lineIdx > 0) parent.appendChild(document.createElement('br'));
            const tokenPattern = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\/(?:pricing|refund-policy|service-delivery-policy|checkout|about|contact|terms|disclaimer|security|blog|privacy-policy)\b|support@jevexaai\.com)/g;
            let lastIndex = 0;
            let match;
            while ((match = tokenPattern.exec(line)) !== null) {
                if (match.index > lastIndex) {
                    parent.appendChild(document.createTextNode(line.slice(lastIndex, match.index)));
                }
                const tok = match[0];
                if (tok.startsWith('**') && tok.endsWith('**')) {
                    const strong = document.createElement('strong');
                    strong.textContent = tok.slice(2, -2);
                    parent.appendChild(strong);
                } else if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
                    const em = document.createElement('em');
                    em.textContent = tok.slice(1, -1);
                    parent.appendChild(em);
                } else if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
                    const code = document.createElement('code');
                    code.className = 'support-inline-code';
                    code.textContent = tok.slice(1, -1);
                    parent.appendChild(code);
                } else if (tok === 'support@jevexaai.com') {
                    const link = document.createElement('a');
                    link.href = `mailto:${tok}`;
                    link.textContent = tok;
                    link.style.cssText = 'color:#22d3ee; text-decoration:underline;';
                    parent.appendChild(link);
                } else if (tok.startsWith('/')) {
                    const link = document.createElement('a');
                    link.href = tok;
                    link.textContent = tok;
                    link.style.cssText = 'color:#22d3ee; text-decoration:underline;';
                    parent.appendChild(link);
                }
                lastIndex = tokenPattern.lastIndex;
            }
            if (lastIndex < line.length) {
                parent.appendChild(document.createTextNode(line.slice(lastIndex)));
            }
        });
    }

    function addAiMessage(text, user = false) {
        const message = document.createElement('p');
        message.className = `support-ai-message${user ? ' user' : ''}`;
        message.style.whiteSpace = 'pre-line';
        if (user) {
            message.textContent = text;
        } else {
            appendFormattedSupportText(message, text);
        }
        aiMessages.appendChild(message);
        aiMessages.scrollTop = aiMessages.scrollHeight;
        return message;
    }

    bindSafe(document.getElementById('supportModalClose'), 'click', closeModal);
    bindSafe(modal, 'click', event => {
        if (event.target === modal) closeModal();
    }, { matches: event => event.target === modal, getKey: () => modal });
    document.addEventListener('keydown', event => {
        if (modal.hidden) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            closeModal();
            return;
        }
        if (event.key !== 'Tab') return;
        const focusable = Array.from(modal.querySelectorAll(
            'button:not(:disabled):not([hidden]), input:not(:disabled):not([hidden]), textarea:not(:disabled):not([hidden]), a[href]'
        )).filter(element => element.getClientRects().length);
        if (!focusable.length) return;
        if (event.shiftKey && document.activeElement === focusable[0]) {
            event.preventDefault();
            focusable[focusable.length - 1].focus();
        } else if (!event.shiftKey && document.activeElement === focusable[focusable.length - 1]) {
            event.preventDefault();
            focusable[0].focus();
        }
    });

    function generateClientSupportReply(userMessage) {
        const raw = String(userMessage || '').trim();
        const q = raw.toLowerCase();
        const knowledgeReply = typeof jevexaSupportKnowledgeReply === 'function' ? jevexaSupportKnowledgeReply(raw) : null;
        if (knowledgeReply) return knowledgeReply;
        const pricingReply = typeof jevexaPlanPricingReply === 'function' ? jevexaPlanPricingReply(raw) : null;
        if (pricingReply) return pricingReply;
        if (/boost|top[ -]?up|extra credits/i.test(q) && /refund|cancel|money\s*back/i.test(q)) return "Boost packs add balance only: Mini Boost $5 for 750 credits, Standard Boost $10 for 2,000 and Power Boost $25 for 5,500. Boosts never expire while your account is active and never renew or unlock engines, thinking or quotas. **Boost credits are non-refundable once delivered** (except billing errors or where law requires). Subscription refunds are separate: request within **7 days** if less than **10%** of the monthly allowance has been used (/refund-policy).";
        if (/boost|top[ -]?up|extra credits/i.test(q)) return "Boost one-time packs at /pricing add balance only: Mini Boost costs $5 for 750 credits, Standard Boost $10 for 2,000 and Power Boost $25 for 5,500. Plan credits are spent first. Boosts never expire while your account is active and never renew or unlock engines, thinking or quotas.";
        if (/\b(?:kya|kaise|kese|hai|hain|hoon|mujhe|batao|samjhao|karo|krdo|kar\s+do|shukriya|salam|bhai|madad)\b/i.test(q)) {
            if (/contact|phone|whatsapp|number|rabta|call/i.test(q)) {
                return "JEVEXA support se rabta:\n• **Email:** support@jevexaai.com\n• Ya **Talk to Human Agent** par click karke ticket bhejein.";
            }
            if (/price|pricing|plan|pro|max|ultra|lite|cost|kharch|kitna/i.test(q)) {
                return "JEVEXA ke 5 transparent plans hain (20% annual discount ke saath):\n• **Free ($0):** 100 one-time welcome credits (no monthly reset), Jevexa Fast (1.0x), Reasoning Instant & Low, 3 roster entries (not login accounts), no wallet-wide daily limit\n• **Lite ($5/mo · $48/yr):** 1,000 credits/mo, Jevexa Smart (2.5x), Reasoning up to Medium, PDF/ZIP uploads, 5 roster entries (not login accounts)\n• **Pro ($15/mo · $144/yr):** 3,500 credits/mo, Jevexa Deep (5.0x), Reasoning up to High, Web Search (15/day, +2 credits per search query), 15 roster entries (not login accounts)\n• **Max ($29/mo · $278/yr):** 7,500 credits/mo, Jevexa Expert (8.0x), Reasoning up to High, Web Search (50/day, +2 credits per search query), 50 roster entries (not login accounts)\n• **Ultra ($49/mo · $470/yr):** 15,000 credits/mo, Jevexa Expert (8.0x), Reasoning up to Extended, Web Search (150/day, +2 credits per search query), 250 workspace roster entries (not separate login accounts; credits stay in the owner wallet)\nPolar par monthly ya annual subscription lein. Credits har mahine reset hote hain. Details /pricing par dekhein ya human support form use karein.";
            }
            if (/credit|token|balance|refund|welcome|daily|cap/i.test(q)) {
                return "Naye accounts ko **100 free welcome credits** milte hain (kisi card ki zaroorat nahi). Total wallet par **zero daily credit spend cap** hai, lekin specific features par alag daily limits laagu hoti hain (maslan Web Search: Pro 15/day, Max 50/day, Ultra 150/day, +2 credits per search query). Refund terms (/refund-policy) <10% usage aur 7 days par laagu hongi.";
            }
            if (/tool|feature|ocr|crm|content|social|analytics|workflow|outreach|email/i.test(q)) {
                return "JEVEXA mein **6 tools bina sign-in ke** open hain (AI Chat, Content Generation, Document OCR, Social Media Assistant, Business Analytics, Data Management) aur **4 tools free sign-in ke saath** khulte hain (Team Admin, Workflow Automation, Mini CRM, Email & Outreach AI).";
            }
            return "Assalam-o-Alaikum! Main JEVEXA Support Assistant hoon. Aap mujhse pricing (/pricing), 100 welcome credits, daily limits, 6 open + 4 sign-in tools, ya Web Search ke baare mein pooch sakte hain. Agar human support chahiye toh Talk to Human Agent par click karein.";
        }
        if (/^(?:hi|hello|hey|aoa|salam|good\s+(?:morning|afternoon|evening))\b[!.?]*$/i.test(raw)) {
            return "Hello! Welcome to JEVEXA Support. How can I help you today? Feel free to ask about our plans (/pricing), 100 welcome credits, tool access (6 guest tools + 4 sign-in tools), or account questions.";
        }
        if (/offline|connect|network|internet|connection/i.test(q)) {
            return "Every JEVEXA workspace monitors your live connection status (`Online` / `Offline`).\n• If your connection drops, cloud workspaces switch to **Offline** so no credits are deducted on failed requests.\n• Once you reconnect, status returns to **Online** automatically.";
        }
        if (/reconcil|stuck|hold|held|awaiting safe|locked|unlock/i.test(q)) {
            return "If a credit reservation is ever held after an interrupted request:\n• You can check the reservation in your credit history. Share the request ID with support if it stays pending.\n• Click **Talk to Human Agent** below if you need manual account assistance.";
        }
        if (/refund|cancel|money\s*back/i.test(q)) {
            return "Subscriptions renew through Polar until canceled. Credits reset monthly, including on annual plans.\n• Eligible purchases carry a **7-day refund** window if less than **10%** of credits are used (/refund-policy). Review details or email support@jevexaai.com.";
        }
        if (/\bpro\b.*(?:cost|price|pricing|much|include)|(?:cost|price|pricing).*\bpro\b/i.test(q)) {
            return "The **Pro Plan** is **$15/mo** (or **$144/yr** billed annually, saving 20%):\n• **3,500 credits/month** with **zero daily credit spend cap** on your wallet\n• **Jevexa Fast (1.0x)**, **Jevexa Smart (2.5x)** & **Jevexa Deep (5.0x)** unlocked\n• **Reasoning up to High** + **Images, PDF & ZIP** uploads · **15 roster entries (not login accounts)**\n• **Live Web Search** (15 requests/day, +2 credits per search query (a reply may run several))\n*Status:* Subscriptions renew through Polar until canceled. Credits reset monthly, including on annual plans. Compare plans at /pricing.";
        }
        if (/welcome\s*credit|how many.*credit|new account.*credit|daily.*cap|spend cap/i.test(q)) {
            return "New JEVEXA accounts receive **100 free welcome credits** upon sign-up (no card required).\n• **Overall Daily Spend Cap:** **Zero daily credit spend cap** — spend freely from your available balance anytime.\n• **Separate Feature Limits:** Rate-guarded features carry per-feature daily quotas (Live Web Search: **15/day** Pro, **50/day** Max, **150/day** Ultra, +2 credits per search query; Free cloud runs: 3 OCR/day, 5 Social/day, 3 Analytics/day).";
        }
        if (/contact|phone|whatsapp|e-?mail|rabta|call/i.test(q)) {
            return "Our team is happy to help! **Email Support:** Response within 24 hours (Mon–Sat).\n• Click **Talk to Human Agent** below to send a support ticket.\n• Email: support@jevexaai.com";
        }
        if (/\b(tools?|features?|capabilities|ocr|crm|content|social|analytics|workflow|outreach|guest)\b/i.test(q)) {
            return "JEVEXA Studio includes 10 tools with clear guest vs. sign-in access:\n• **6 Guest-Accessible Tools (Try free — no sign-in):** AI Chat, Content Generation, Document OCR, Social Media Assistant, Business Analytics, and Data Management.\n• **4 Sign-In Required Tools (Free account + 100 welcome credits):** Team Admin, Workflow Automation, Mini CRM, and Email & Outreach AI.";
        }
        if (/\blite\b/i.test(q) && !/\b(?:pro|max|ultra|free|all|compare|vs)\b/i.test(q) && /cost|price|pricing|much|include|plan|credit|boost/i.test(q)) {
            return "The **Lite Plan** is **$5/mo** (or **$48/yr** billed annually, saving 20%):\n• **1,000 credits/month** (reset monthly, including on annual plans)\n• **Jevexa Fast (1.0x)** & **Jevexa Smart (2.5x)** unlocked\n• **Reasoning up to Medium** · **Images, PDF (25 pages) & ZIP (15 MB)** uploads · **5 roster entries (not login accounts)** · **Live Web Search not included**\n• **Lite vs. Boost Mini ($5 one-time):** Boost Mini adds **750 credits only (available while your account stays active)** (no renewal, no Jevexa Smart or PDF/ZIP unlock). Lite gives **1,000 credits/mo + Jevexa Smart + PDF/ZIP**.\nCompare plans at /pricing.";
        }
        if (/image\s*(generation|generator)|generat\w*\s+(an?\s+)?image|text[\s-]*to[\s-]*image|create\s+(an?\s+)?image|draw\s+(an?\s+)?image/i.test(q)) {
            return "Image generation is **coming soon** at JEVEXA — it is not available yet and no credits are charged for it.\n• **Planned pricing:** Standard image generation **12 credits** on paid plans (Lite and above); Quality image generation **45 credits** on **Pro, Max, and Ultra**\n• **Guests and Free accounts** will not be able to generate images\n• A **failed generation** will release its full held credits automatically, so failed generations cost 0 credits\n• **Image attachment (+2 credits)** for attaching an image to a chat is separate from image generation";
        }
        if (/price|pricing|\bplans?\b|ultra|pro|lite|max|annual|discount|subscription|buy|checkout|polar/i.test(q)) {
            return "JEVEXA offers 5 plans with a **20% annual discount** on paid tiers:\n• **Free ($0):** 100 one-time welcome credits (no monthly reset), Jevexa Fast (1.0x), Reasoning Instant & Low, 3 roster entries (not login accounts), zero daily credit spend cap (active now)\n• **Lite ($5/mo · $48/yr):** 1,000 credits/month, Jevexa Smart (2.5x), Reasoning up to Medium, PDF & ZIP uploads, 5 roster entries (not login accounts)\n• **Pro ($15/mo · $144/yr):** 3,500 credits/month, Jevexa Deep (5.0x), Reasoning up to High, Live Web Search (15/day, +2 credits per search query), 15 roster entries (not login accounts)\n• **Max ($29/mo · $278/yr):** 7,500 credits/month, Jevexa Expert (8.0x), Reasoning up to High, Web Search (50/day, +2 credits per search query), 50 roster entries (not login accounts)\n• **Ultra ($49/mo · $470/yr):** 15,000 credits/month, Jevexa Expert (8.0x), Reasoning up to Extended, Web Search (150/day, +2 credits per search query), 250 workspace roster entries (not separate login accounts; credits stay in the owner wallet)\n*Checkout Status:* Subscriptions renew through Polar until canceled. Credits reset monthly, including on annual plans. Visit /pricing for full specs.";
        }
        if (/credit|token|balance|cost|quota|rate limit/i.test(q)) {
            return "JEVEXA includes **100 free welcome credits** on new accounts (no card required) with **no wallet-wide daily limit** on your wallet.\n• **Engines:** Jevexa Fast (1.0x), Jevexa Smart (2.5x), Jevexa Deep (5.0x), Jevexa Expert (8.0x)\n• **Add-ons & Feature Quotas:** Web Search (+2 credits per search query (a reply may run several) · Pro 15/day, Max 50/day, Ultra 150/day), Image attachment (+2 credits), PDF (+1 credit), ZIP (+1 credit)\n• **Image Generation:** Coming soon — planned Standard 12 credits on paid plans (Lite and above), Quality 45 credits on Pro, Max, and Ultra; guests and Free accounts cannot generate images, and no credits are charged for generation yet. A failed generation will release its full held credits. Image attachment (+2 credits) is separate from image generation.\nEvery response displays **Used credit** and **Remaining credit** underneath.";
        }
        if (/think|reasoning|model|search|upload|attachment|pdf|zip|file/i.test(q)) {
            return "Here is how JEVEXA engines, thinking, search, and uploads work:\n• **Engines:** Jevexa Fast (1.0x, Free+), Jevexa Smart (2.5x, Lite+), Jevexa Deep (5.0x, Pro+), Jevexa Expert (8.0x, Max+)\n• **Reasoning:** Instant/Low on Guest & Free · Medium on Lite · High on Pro & Max · Extended on Ultra\n• **Live Web Search:** 15/day on Pro, 50/day on Max, 150/day on Ultra (+2 credits per search query (a reply may run several))\n• **Uploads:** Free allows 5 images (5 MB); Lite+ unlocks PDF & ZIP archives.";
        }
        if (/human|agent|support|maaz|contact|ticket|email|phone|call/i.test(q)) {
            return "Our team is happy to help! **Email Support:** Response within 24 hours (Mon–Sat).\n• Click **Talk to Human Agent** below to send a support ticket.\n• Email: support@jevexaai.com";
        }
        if (/login|signin|sign in|signup|sign up|register|account|password|forgot/i.test(q)) {
            return "To sign in or create an account:\n• Click **Get Started** or **Login** in the top-right navigation bar.\n• New accounts receive **100 free welcome credits** after email verification (or instantly with Google/GitHub sign-in).\n• Use **Forgot password?** in the login dialog if you need a reset.";
        }
        return "Happy to help! Ask me about JEVEXA plans (/pricing), **100 welcome credits**, daily spend cap vs. feature limits, or our 6 guest tools + 4 sign-in tools—or click **Talk to Human Agent** to open a ticket.";
    }

    function isCurrentlyOffline() {
        if (window.JEVEXA_CONNECTIVITY && typeof window.JEVEXA_CONNECTIVITY.isOnline === 'function') {
            return !window.JEVEXA_CONNECTIVITY.isOnline();
        }
        return typeof navigator !== 'undefined' && !navigator.onLine;
    }

    bindSafe(aiForm, 'submit', async event => {
        event.preventDefault();
        const message = aiInput.value.trim();
        if (!message || aiBusy) return;
        if (isCurrentlyOffline()) {
            addAiMessage('⚠️ You are currently offline. Please check your internet connection and try again.');
            return;
        }
        // Known-fact questions get the deterministic exact answer
        // immediately, without depending on the server reply.
        const deterministicReply = jevexaSupportKnowledgeReply(message) || jevexaPlanPricingReply(message);
        if (deterministicReply) {
            addAiMessage(message, true);
            aiInput.value = '';
            addAiMessage(deterministicReply);
            aiHistory.push({ role: 'user', content: message }, { role: 'assistant', content: deterministicReply });
            if (aiHistory.length > 12) aiHistory.splice(0, aiHistory.length - 12);
            aiInput.focus({preventScroll:true});
            return;
        }
        aiBusy = true;
        aiSend.disabled = true;
        aiInput.disabled = true;
        addAiMessage(message, true);
        aiInput.value = '';
        const typing = addAiMessage('Thinking…');
        typing.classList.add('support-typing');
        typing.setAttribute('role', 'status');
        let controller = null;
        let timeoutId = null;
        // r120 C-02: failures get an honest message + Retry and are
        // NOT recorded in aiHistory as a normal assistant turn (the
        // retry resubmits the same question, so nothing is duplicated).
        const showSupportFailure = text => {
            const failureMessage = addAiMessage(text);
            failureMessage.classList.add('support-ai-error');
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'support-retry-btn';
            retry.textContent = 'Retry question';
            retry.addEventListener('click', () => {
                retry.remove();
                aiInput.value = message;
                aiForm.requestSubmit();
            });
            failureMessage.appendChild(document.createElement('br'));
            failureMessage.appendChild(retry);
        };
        try {
            controller = new AbortController();
            timeoutId = window.setTimeout(() => controller.abort(), 12000);
            const turnstileToken = await window.JEVEXA_REQUEST_TURNSTILE?.('chat', controller.signal);
            // r120 C-08: tone enum only from main-chat settings.
            let supportUserId = null;
            try {
                const owner = typeof window.JEVEXA_WORKSPACE_OWNER === 'function'
                    ? window.JEVEXA_WORKSPACE_OWNER() : null;
                supportUserId = owner && owner !== 'guest' ? owner : null;
                if (!supportUserId) {
                    const session = await getSession().catch(() => null);
                    supportUserId = session?.user?.id || null;
                }
            } catch (_) { supportUserId = null; }
            const response = await fetch('/api/support/ai', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    message,
                    turnstileToken,
                    history: aiHistory.slice(-6),
                    customSettings: { tone: jevexaSupportToneFor(supportUserId) }
                }),
                signal: controller.signal
            });
            const result = await response.json().catch(() => ({}));
            typing.remove();
            if (!response.ok) {
                showSupportFailure(jevexaSupportErrorMessage(response.status, result));
                return;
            }
            const reply = (typeof result?.reply === 'string' && result.reply.trim())
                ? result.reply.trim() : '';
            if (!reply) {
                showSupportFailure(jevexaSupportErrorMessage(502, result));
                return;
            }
            const generationNote = jevexaSupportGenerationNote(result);
            const replyMessage = addAiMessage(generationNote ? `${reply}\n\n${generationNote}` : reply);
            if (typeof result?.generation_mode === 'string') {
                replyMessage.dataset.generationMode = result.generation_mode;
            }
            aiHistory.push({ role: 'user', content: message }, { role: 'assistant', content: reply });
            if (aiHistory.length > 12) aiHistory.splice(0, aiHistory.length - 12);
        } catch (error) {
            typing.remove();
            console.warn('Support AI request failed:', error);
            showSupportFailure(error?.name === 'AbortError'
                ? 'Live support AI took too long to answer. Please tap Retry question, or click Talk to Human Agent for help.'
                : 'Live support AI could not be reached. Please check your connection and tap Retry question, or click Talk to Human Agent for help.');
        } finally {
            if (timeoutId !== null) window.clearTimeout(timeoutId);
            aiBusy = false;
            aiSend.disabled = false;
            aiInput.disabled = false;
            aiInput.focus({preventScroll:true});
        }
    });

    document.querySelectorAll('[data-support-chip]').forEach(chip => {
        bindSafe(chip, 'click', () => {
            if (aiBusy) return;
            aiInput.value = chip.getAttribute('data-support-chip') || '';
            aiForm.requestSubmit();
        });
    });

    bindSafe(document.getElementById('supportHumanButton'), 'click', async () => {
        if (connectingTimer !== null) {
            window.clearTimeout(connectingTimer);
            connectingTimer = null;
        }
        document.getElementById('supportAiPhase').hidden = true;
        document.getElementById('supportHumanButton').hidden = true;
        const connectingEl = document.getElementById('supportConnecting');
        if (connectingEl) connectingEl.hidden = true;
        await prefillTicketForm();
        form.hidden = false;
        document.getElementById('supportName')?.focus();
    });

    bindSafe(form, 'submit', async event => {
        event.preventDefault();
        if (ticketBusy) return;
        if (isCurrentlyOffline()) {
            setTicketStatus('You are currently offline. Please check your connection and try again.', 'error');
            return;
        }

        if (submitButton) {
            submitButton.disabled = true;
            submitButton.textContent = 'Sending…';
        }
        setTicketStatus('Sending your message…', 'pending');
        ticketBusy = true;
        let controller = null;
        let timeoutId = null;
        let response = null;
        let lastError = null;

        try {
            for (let attempt = 0; attempt < 2; attempt++) {
                controller = new AbortController();
                timeoutId = window.setTimeout(() => controller.abort(), 15000);
                try {
                    response = await fetch('/api/support-ticket', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            name: document.getElementById('supportName')?.value || '',
                            email: document.getElementById('supportEmail')?.value || '',
                            message: document.getElementById('supportMessage')?.value || ''
                        }),
                        signal: controller.signal
                    });
                    lastError = null;
                    if (response.ok || (response.status >= 400 && response.status < 500)) {
                        break;
                    }
                    if (attempt === 0 && [502, 503, 504].includes(response.status)) {
                        await new Promise(r => setTimeout(r, 600));
                        continue;
                    }
                    break;
                } catch (err) {
                    lastError = err;
                    if (err?.name === 'AbortError') throw err;
                    if (attempt === 0) {
                        await new Promise(r => setTimeout(r, 600));
                        continue;
                    }
                    throw err;
                } finally {
                    if (timeoutId !== null) window.clearTimeout(timeoutId);
                    timeoutId = null;
                }
            }
            if (!response && lastError) throw lastError;
            const result = await response.json().catch(() => ({}));
            if (!response.ok || result.success !== true || typeof result.ticketId !== 'string') {
                const ticketReference = typeof result.ticketId === 'string' ? ` Ticket reference: ${result.ticketId}.` : '';
                throw new Error(`${(typeof result.error === 'string' ? result.error : result.error?.message) || result.message || 'Your support request could not be submitted.'}${ticketReference}`);
            }
            form.hidden = true;
            document.getElementById('supportSuccess').hidden = false;
            setTicketStatus(result.notified === true ? `Message sent. Ticket ${result.ticketId} was saved and Maaz was notified.` : `Message sent. Ticket ${result.ticketId} was saved, but the email notification could not be confirmed — for urgent billing help, also email support@jevexaai.com with your ticket ID.`, 'success');
        } catch (error) {
            console.error('Support ticket submission failed:', error);
            setTicketStatus(
                error?.name === 'AbortError'
                    ? 'This request took too long. Please check your connection and try again.'
                    : error?.message || 'Your support request could not be submitted. Please try again.',
                'error'
            );
        } finally {
            if (timeoutId !== null) window.clearTimeout(timeoutId);
            ticketBusy = false;
            if (submitButton) {
                submitButton.disabled = false;
                submitButton.textContent = 'Send & Notify Maaz';
            }
        }
    });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initSupportModal);
    } else {
        initSupportModal();
    }
})();
