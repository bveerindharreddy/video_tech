export type Session = { token: string; role: string; label: string; eventId?: string; permissions: string[] };
export type EventRecord = { mediaProvider?: string; eventId: string; title: string; hostName: string; state: string; viewers?: number; recordingEnabled?: boolean; retentionDays?: number; replayPublic?: boolean };

export class ViventApi {
  token = localStorage.getItem("vivent:token") || "";
  constructor(public baseUrl = localStorage.getItem("vivent:baseUrl") || "") {}
  setBaseUrl(value: string) { const normalized = value.trim().replace(/\/$/, ""); if (normalized) { const url = new URL(normalized); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new Error("Enter a server origin such as https://stream.example.com"); } this.baseUrl = normalized; localStorage.setItem("vivent:baseUrl", this.baseUrl); }
  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(`${this.baseUrl}/api/v1${path}`, { ...init, signal: init.signal || AbortSignal.timeout(20000), headers: { "Content-Type": "application/json", ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}), ...init.headers } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) { if ((response.status === 401 || (response.status === 403 && body.error === "Access has been revoked")) && !path.startsWith("/auth/")) { this.clear(); window.dispatchEvent(new Event("vivent:session-expired")); } throw new Error(body.error || `Request failed (${response.status})`); }
    if (!response.headers.get("content-type")?.includes("application/json")) throw new Error("The server returned an unexpected response. Check the server URL.");
    return body as T;
  }
  async publisher(apiKey: string) { const data = await this.request<any>("/auth/token", { method: "POST", body: JSON.stringify({ apiKey }) }); this.token = data.token; localStorage.setItem("vivent:token", this.token); return { token: data.token, role: "host", label: data.publisher.name, permissions: ["manage_stream", "manage_chat", "manage_guests", "manage_access"] } as Session; }
  async delegate(accessToken: string) { const data = await this.request<any>("/auth/event-token", { method: "POST", body: JSON.stringify({ accessToken }) }); this.token = data.token; localStorage.setItem("vivent:token", this.token); return { token: data.token, role: data.role, label: data.label, eventId: data.eventId, permissions: data.permissions } as Session; }
  clear() { this.token = ""; localStorage.removeItem("vivent:token"); }
}
