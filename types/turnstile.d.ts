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
            action: "chat" | "auth";
            size: "normal" | "compact";
            theme: "auto";
            retry: "never";
            "response-field": false;
            callback(token: string): void;
            "error-callback"(): boolean;
            "expired-callback"(): void;
            "timeout-callback"(): void;
            "unsupported-callback"(): void;
        }): string;
        remove(widgetId: string): void;
    };
    JEVEXA_REQUEST_TURNSTILE(action: "chat" | "auth", signal?: AbortSignal): Promise<string | undefined>;
}
