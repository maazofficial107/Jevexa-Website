// Browser-facing configuration only. Siteverify credentials stay on the Worker.
interface Window {
    JEVEXA_SUPABASE_CONFIG?: {
        url?: string;
        anonKey?: string;
        turnstileSiteKey?: string | null;
        turnstileEnabled?: boolean;
        turnstileAuthEnabled?: boolean;
        [otherSetting: string]: unknown;
    };
    turnstile?: {
        render(target: HTMLElement, options: {
            sitekey: string;
            action: "chat" | "content" | "auth";
            execution?: "render" | "execute";
            appearance?: "always" | "execute" | "interaction-only";
            size: "normal" | "compact";
            theme: "auto";
            retry: "never";
            "refresh-expired"?: "auto" | "manual" | "never";
            "refresh-timeout"?: "auto" | "manual" | "never";
            "response-field": false;
            callback(token: string): void;
            "before-interactive-callback"?(): void;
            "after-interactive-callback"?(): void;
            "error-callback"(): boolean;
            "expired-callback"(): void;
            "timeout-callback"(): void;
            "unsupported-callback"(): void;
        }): string;
        reset?(widgetId?: string): void;
        execute?(widgetId?: string): void;
        remove(widgetId: string): void;
    };
    JEVEXA_REQUEST_TURNSTILE(
        action: "chat" | "content" | "auth",
        signal?: AbortSignal,
        options?: {
            explicit?: boolean;
            // Dialog/failure copy context (NEW-01): auth surfaces name
            // their resubmit action; chat/content default to guest copy.
            context?: "login" | "signup" | "forgot" | "checkout" | "guest" | "auth";
        }
    ): Promise<string | undefined>;
    JEVEXA_PREWARM_TURNSTILE?: (action?: "chat" | "content") => Promise<void>;
    JEVEXA_CONSUME_CACHED_TURNSTILE_TOKEN?: (action?: "chat" | "content") => string | undefined;
    JEVEXA_IS_TURNSTILE_ACTIVE?: () => boolean;
    JEVEXA_RESET_TURNSTILE?: (options?: { remove?: boolean }) => void;
}
