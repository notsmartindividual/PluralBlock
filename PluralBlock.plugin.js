/**
 * @name PluralBlock
 * @author you
 * @version 1.0.0
 * @description Right-click a webhook message (PluralKit etc.) and block everything with the same name + avatar. Blocked messages collapse into a "N blocked messages" row like normal blocks.
 */

module.exports = class PluralBlock {
    constructor() {
        this.id = "PluralBlock";
        this.rules = [];
        this.revealed = new Set();
        this.scheduled = false;
    }

    /* ---------- lifecycle ---------- */

    start() {
        this.rules = BdApi.Data.load(this.id, "rules") || [];

        BdApi.DOM.addStyle(this.id, `
            li[data-pb="hide"] > * { display: none !important; }
            li[data-pb="hide"][data-pb-follow] { display: none !important; }
            li[data-pb="hide"] { padding: 2px 0 !important; }
            li[data-pb-leader]::before {
                content: attr(data-pb-label);
                display: block;
                margin: 6px 16px;
                padding: 10px 14px;
                border: 1px solid #5c5f66;
                border-radius: 8px;
                background: #000;
                color: #fff;
                font-size: 15px;
                font-weight: 500;
                cursor: pointer;
                user-select: none;
            }
            li[data-pb-leader]:hover::before {
                background: #1a1a1a;
                border-color: #9a9da5;
            }
            .pb-menuitem {
                display: flex; align-items: center; justify-content: space-between;
                margin: 2px 8px; padding: 6px 8px; border-radius: 2px;
                font-size: 14px; line-height: 18px; cursor: pointer;
                color: var(--status-danger, #f23f42);
            }
            .pb-menuitem:hover { background: var(--status-danger, #f23f42); color: #fff; }
            .pb-menusep { height: 1px; margin: 4px 8px; background: var(--background-modifier-accent, #4e505899); }
        `);

        this.lastMsg = null;
        this.ctxListener = (e) => {
            const li = e.target?.closest?.('li[id^="chat-messages-"]');
            this.lastMsg = li ? this.getMessage(li) : null;
        };
        document.addEventListener("contextmenu", this.ctxListener, true);

        this.ctxPatch = (retVal, props) => this.patchContextMenu(retVal, props);
        BdApi.ContextMenu.patch("message", this.ctxPatch);

        this.clickHandler = (e) => this.onClick(e);
        document.addEventListener("click", this.clickHandler, true);

        this.observer = new MutationObserver(() => {
            this.scheduleScan();
            this.tryInjectMenu();
        });
        this.observer.observe(document.body, { childList: true, subtree: true });

        this.scheduleScan();
        console.log("[PluralBlock] started");
        BdApi.UI.showToast("PluralBlock loaded", { type: "info" });
    }

    stop() {
        document.removeEventListener("contextmenu", this.ctxListener, true);
        BdApi.ContextMenu.unpatch("message", this.ctxPatch);
        document.removeEventListener("click", this.clickHandler, true);
        this.observer?.disconnect();
        BdApi.DOM.removeStyle(this.id);
        document.querySelectorAll("li[data-pb]").forEach((li) => {
            li.removeAttribute("data-pb");
            li.removeAttribute("data-pb-follow");
            li.removeAttribute("data-pb-leader");
            li.removeAttribute("data-pb-label");
        });
        this.revealed.clear();
    }

    /* ---------- rules ---------- */

    saveRules() {
        BdApi.Data.save(this.id, "rules", this.rules);
        this.revealed.clear();
        this.scheduleScan();
    }

    matches(rule, author) {
        if (!author) return false;
        if ((author.username || "").toLowerCase() !== rule.name.toLowerCase()) return false;
        if (rule.mode === "name") return true;
        return (author.avatar || null) === (rule.avatar || null);
    }

    isBlocked(message) {
        if (!message || !(message.webhookId || message.webhook_id)) return false;
        return this.rules.some((r) => this.matches(r, message.author));
    }

    addRule(message, mode) {
        const name = message.author.username;
        const avatar = message.author.avatar || null;
        const exists = this.rules.some(
            (r) => r.name.toLowerCase() === name.toLowerCase() && r.mode === mode && (mode === "name" || r.avatar === avatar)
        );
        if (!exists) this.rules.push({ name, avatar, mode });
        this.saveRules();
        BdApi.UI.showToast(`Blocked "${name}"`, { type: "success" });
    }

    /* ---------- context menu ---------- */

    patchContextMenu(retVal, props) {
        try {
            let message = props?.message;

            // fallback: find the message from the element that was right-clicked
            if (!message && props?.target) {
                const li = props.target.closest?.('li[id^="chat-messages-"]');
                if (li) message = this.getMessage(li);
            }

            console.log("[PluralBlock] context menu opened", { message, props });
            if (!message || !message.author) return;

            // webhooks, or anything flagged as a bot (covers odd webhook cases)
            const isWebhook = message.webhookId || message.webhook_id || message.author.bot;
            if (!isWebhook) return;

            const group = BdApi.ContextMenu.buildMenuChildren([
                { type: "separator" },
                {
                    type: "group",
                    items: [
                        {
                            type: "text",
                            id: "pluralblock-both",
                            label: "Block Webhook User (name + avatar)",
                            danger: true,
                            action: () => this.addRule(message, "both")
                        },
                        {
                            type: "text",
                            id: "pluralblock-name",
                            label: "Block Webhook User (name only)",
                            danger: true,
                            action: () => this.addRule(message, "name")
                        }
                    ]
                }
            ]);

            if (!Array.isArray(retVal.props.children)) {
                retVal.props.children = [retVal.props.children];
            }
            retVal.props.children.push(...group);
        } catch (err) {
            console.error("[PluralBlock] context menu patch failed", err);
        }
    }

    /* ---------- DOM-based menu injection (fallback that doesn't rely on React patching) ---------- */

    tryInjectMenu() {
        const msg = this.lastMsg;
        if (!msg || !msg.author) return;
        if (!(msg.webhookId || msg.webhook_id || msg.author.bot)) return;

        document.querySelectorAll('div[role="menu"]').forEach((menu) => {
            if (menu.dataset.pbDone) return;
            const label = (menu.getAttribute("aria-label") || "") + " " + (menu.id || "");
            if (!/message/i.test(label)) return;
            if (/Block Webhook User/.test(menu.textContent)) { menu.dataset.pbDone = "1"; return; }

            menu.dataset.pbDone = "1";
            const host = menu.querySelector('[class*="scroller"]') || menu;

            const sep = document.createElement("div");
            sep.className = "pb-menusep";
            host.appendChild(sep);

            const make = (text, mode) => {
                const item = document.createElement("div");
                item.className = "pb-menuitem";
                item.setAttribute("role", "menuitem");
                item.textContent = text;
                item.addEventListener("click", (e) => {
                    e.stopPropagation();
                    this.addRule(msg, mode);
                    try { BdApi.ContextMenu.close(); } catch (err) {
                        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true }));
                    }
                });
                host.appendChild(item);
            };
            make("Block Webhook User (name + avatar)", "both");
            make("Block Webhook User (name only)", "name");
        });
    }

    /* ---------- message lookup ---------- */

    getMessage(li) {
        const m = /chat-messages-(\d+)-(\d+)/.exec(li.id);
        if (m) {
            try {
                const store = BdApi.Webpack.getStore("MessageStore");
                const msg = store?.getMessage(m[1], m[2]);
                if (msg) return msg;
            } catch (e) { /* fall through */ }
        }
        // fallback: walk the React fiber
        try {
            let fiber = BdApi.ReactUtils.getInternalInstance(li);
            for (let i = 0; fiber && i < 40; i++, fiber = fiber.return) {
                const msg = fiber.memoizedProps?.message;
                if (msg?.author) return msg;
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    /* ---------- hiding ---------- */

    scheduleScan() {
        if (this.scheduled) return;
        this.scheduled = true;
        requestAnimationFrame(() => {
            this.scheduled = false;
            this.scan();
        });
    }

    setAttr(el, name, value) {
        if (value === null) {
            if (el.hasAttribute(name)) el.removeAttribute(name);
        } else if (el.getAttribute(name) !== value) {
            el.setAttribute(name, value);
        }
    }

    scan() {
        const lis = document.querySelectorAll('li[id^="chat-messages-"]');
        let run = null; // { members: [li], leaderId }

        const finishRun = () => {
            if (!run) return;
            const expanded = this.revealed.has(run.leaderId);
            const n = run.members.length;
            run.members.forEach((li, i) => {
                this.setAttr(li, "data-pb", expanded ? "show" : "hide");
                if (i === 0) {
                    this.setAttr(li, "data-pb-follow", null);
                    this.setAttr(li, "data-pb-leader", "");
                    this.setAttr(
                        li,
                        "data-pb-label",
                        expanded
                            ? `\u25BE Hide ${n} blocked message${n === 1 ? "" : "s"}`
                            : `\u25B8 ${n} blocked message${n === 1 ? "" : "s"} \u2014 click to show`
                    );
                } else {
                    this.setAttr(li, "data-pb-follow", "");
                    this.setAttr(li, "data-pb-leader", null);
                    this.setAttr(li, "data-pb-label", null);
                }
            });
            run = null;
        };

        lis.forEach((li) => {
            const msg = this.getMessage(li);
            if (!(msg && this.isBlocked(msg))) {
                finishRun();
                ["data-pb", "data-pb-follow", "data-pb-leader", "data-pb-label"].forEach((a) => this.setAttr(li, a, null));
                return;
            }

            const last = run && run.members[run.members.length - 1];
            if (run && last && li.previousElementSibling === last) {
                run.members.push(li);
            } else {
                finishRun();
                run = { members: [li], leaderId: msg.id };
            }
        });
        finishRun();
    }

    onClick(e) {
        const li = e.target;
        // only the bar (the li itself / its ::before) toggles; clicks on revealed message content do nothing
        if (!li || li.tagName !== "LI" || !li.hasAttribute("data-pb-leader")) return;
        e.preventDefault();
        e.stopPropagation();

        const run = [li];
        let next = li.nextElementSibling;
        while (next && next.hasAttribute("data-pb-follow")) {
            run.push(next);
            next = next.nextElementSibling;
        }

        const expanded = li.getAttribute("data-pb") === "show";
        run.forEach((el) => {
            const msg = this.getMessage(el);
            if (!msg) return;
            if (expanded) this.revealed.delete(msg.id);
            else this.revealed.add(msg.id);
        });
        this.scan();
    }

    /* ---------- settings panel ---------- */

    getSettingsPanel() {
        const panel = document.createElement("div");
        panel.style.cssText = "color: var(--text-normal); padding: 8px;";

        const render = () => {
            panel.innerHTML = "";
            const title = document.createElement("h2");
            title.textContent = "Blocked webhook users";
            title.style.cssText = "margin-bottom: 12px; font-weight: 600;";
            panel.appendChild(title);

            if (!this.rules.length) {
                const empty = document.createElement("div");
                empty.textContent = "Nothing blocked. Right-click a webhook message to add one.";
                empty.style.color = "var(--text-muted)";
                panel.appendChild(empty);
                return;
            }

            this.rules.forEach((rule, i) => {
                const row = document.createElement("div");
                row.style.cssText = "display:flex; align-items:center; justify-content:space-between; padding:6px 0; border-bottom:1px solid var(--background-modifier-accent);";

                const label = document.createElement("span");
                label.textContent = `${rule.name}  (${rule.mode === "name" ? "name only" : "name + avatar"})`;

                const btn = document.createElement("button");
                btn.textContent = "Unblock";
                btn.style.cssText = "background: var(--button-danger-background); color: white; border: none; border-radius: 4px; padding: 4px 12px; cursor: pointer;";
                btn.onclick = () => {
                    this.rules.splice(i, 1);
                    this.saveRules();
                    render();
                };

                row.append(label, btn);
                panel.appendChild(row);
            });
        };

        render();
        return panel;
    }
};
