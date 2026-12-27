import type {
  CreateJobInput,
  FieldError,
  Job,
  JobMetrics,
  ListJobsParams,
  Pagination,
  ReadyHealth,
  User,
} from "../types/api";

const TOKEN_KEY = "taskforge_token";

export const API_BASE_URL =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") ||
  "http://localhost:4001";

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearStoredToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  status: number;
  errors?: FieldError[];

  constructor(message: string, status: number, errors?: FieldError[]) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.errors = errors;
  }
}

interface RequestOptions extends RequestInit {
  skipAuth?: boolean;
  allowStatus?: number[];
}

async function apiRequest<T>(
  path: string,
  options: RequestOptions = {}
): Promise<{ status: number; data: T }> {
  const { skipAuth = false, allowStatus = [], headers, ...rest } = options;

  const token = skipAuth ? null : getStoredToken();

  const mergedHeaders = new Headers(headers);
  if (!mergedHeaders.has("Content-Type") && rest.body !== undefined) {
    mergedHeaders.set("Content-Type", "application/json");
  }
  if (token) {
    mergedHeaders.set("Authorization", `Bearer ${token}`);
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...rest,
    headers: mergedHeaders,
  });

  const payload = (await response.json().catch(() => null)) as
    | ({ success?: boolean; message?: string; errors?: FieldError[] } & T)
    | null;

  if (response.status === 401 && !skipAuth && unauthorizedHandler) {
    unauthorizedHandler();
  }

  const isAllowed = response.ok || allowStatus.includes(response.status);
  if (!isAllowed) {
    throw new ApiError(
      payload?.message || `Request failed with status ${response.status}`,
      response.status,
      payload?.errors
    );
  }

  return {
    status: response.status,
    data: (payload ?? {}) as T,
  };
}

export const authApi = {
  async register(input: { email: string; password: string; name?: string }) {
    const { data } = await apiRequest<{
      success: boolean;
      message: string;
      user: User;
    }>("/api/auth/register", {
      method: "POST",
      skipAuth: true,
      body: JSON.stringify(input),
    });
    return data;
  },

  async login(input: { email: string; password: string }) {
    const { data } = await apiRequest<{
      success: boolean;
      message: string;
      token: string;
      user: User;
    }>("/api/auth/login", {
      method: "POST",
      skipAuth: true,
      body: JSON.stringify(input),
    });
    return data;
  },

  async me() {
    const { data } = await apiRequest<{ success: boolean; user: User }>(
      "/api/auth/me"
    );
    return data.user;
  },
};

export const healthApi = {
  async ready(): Promise<ReadyHealth> {
    const { data } = await apiRequest<ReadyHealth>("/health/ready", {
      skipAuth: true,
      allowStatus: [503],
    });
    return data;
  },
};

export const jobsApi = {
  async list(params: ListJobsParams = {}) {
    const search = new URLSearchParams();
    if (params.page) search.set("page", String(params.page));
    if (params.limit) search.set("limit", String(params.limit));
    if (params.status) search.set("status", params.status);
    if (params.priority) search.set("priority", params.priority);
    if (params.scheduled) search.set("scheduled", params.scheduled);

    const query = search.toString();
    const { data } = await apiRequest<{
      success: boolean;
      data: Job[];
      pagination: Pagination;
    }>(`/api/jobs${query ? `?${query}` : ""}`);
    return data;
  },

  async get(id: string) {
    const { data } = await apiRequest<{ success: boolean; data: Job }>(
      `/api/jobs/${id}`
    );
    return data.data;
  },

  async create(input: CreateJobInput) {
    const { idempotencyKey, ...body } = input;
    const headers: Record<string, string> = {};
    if (idempotencyKey?.trim()) {
      headers["Idempotency-Key"] = idempotencyKey.trim();
    }

    const { status, data } = await apiRequest<{
      success: boolean;
      data: Job;
      message: string;
    }>("/api/jobs", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

    return {
      ...data,
      isIdempotentReplay: status === 200,
    };
  },

  async cancel(id: string) {
    const { data } = await apiRequest<{ success: boolean; message: string }>(
      `/api/jobs/${id}/cancel`,
      { method: "POST" }
    );
    return data;
  },

  async retry(id: string) {
    const { data } = await apiRequest<{
      success: boolean;
      message: string;
      data: { jobId: string; status: string };
    }>(`/api/jobs/${id}/retry`, { method: "POST" });
    return data;
  },

  async remove(id: string) {
    const { data } = await apiRequest<{ success: boolean; message: string }>(
      `/api/jobs/${id}`,
      { method: "DELETE" }
    );
    return data;
  },

  async metrics() {
    const { data } = await apiRequest<{ success: boolean; data: JobMetrics }>(
      "/api/jobs/metrics"
    );
    return data.data;
  },
};
