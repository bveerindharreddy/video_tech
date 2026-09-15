export type Session = { token: string; role: string; label: string; eventId?: string; permissions: string[] };
export type EventRecord = { eventId: string; title: string; hostName: string; state: string; viewers?: number; recordingEnabled?: boolean; retentionDays?: number };

export class ViventApi {
  token = localStorage.getItem("vivent:token") || "";
  constructor(public baseUrl = localStorage.getItem("vivent:baseUrl") || "") {}
  setBaseUrl(value: string) { this.baseUrl = value.replace(/\/$/, ""); localStorage.setItem("vivent:baseUrl", this.baseUrl); }
  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(`${this.baseUrl}/api/v1${path}`, { ...init, headers: { "Content-Type": "application/json", ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}), ...init.headers } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
    return body as T;
  }
  async publisher(apiKey: string) { const data = await this.request<any>("/auth/token", { method: "POST", body: JSON.stringify({ apiKey }) }); this.token = data.token; localStorage.setItem("vivent:token", this.token); return { token: data.token, role: "host", label: data.publisher.name, permissions: ["manage_stream", "manage_chat", "manage_guests", "manage_access"] } as Session; }
  async delegate(accessToken: string) { const data = await this.request<any>("/auth/event-token", { method: "POST", body: JSON.stringify({ accessToken }) }); this.token = data.token; localStorage.setItem("vivent:token", this.token); return { token: data.token, role: data.role, label: data.label, eventId: data.eventId, permissions: data.permissions } as Session; }
  clear() { this.token = ""; localStorage.removeItem("vivent:token"); }
}
