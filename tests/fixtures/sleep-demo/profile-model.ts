import { analyzeSleep, type SleepOptions, type SleepSample } from "@/features/health/sleep-model";
import type { DemoScenario } from "./demo-data";

export interface HealthProfile { profile_id: string; name: string }
export interface ProfileSleepSample extends SleepSample { profile_id: string; device_id: string | null }
export interface HealthDevice { profile_id: string; device_id: string; name: string; description: string }
export interface HealthSource { profile_id: string; source_id: string; label: string; description: string }
export interface ProfileDataset {
  profile: HealthProfile;
  samples: Record<DemoScenario, readonly ProfileSleepSample[]>;
  devices: readonly HealthDevice[];
  sources: readonly HealthSource[];
  updated_at: string | null;
}
export interface ProfileView { scenario: DemoScenario; timezone: string; chosen: string; tableOpen: boolean }
export interface HealthDemoState {
  datasets: readonly ProfileDataset[];
  selected_profile_id: string;
  views: Record<string, ProfileView>;
  pending_clear_profile_id: string | null;
}

export function requireProfile(datasets: readonly ProfileDataset[], profileId: string): ProfileDataset {
  const dataset = datasets.find(d => d.profile.profile_id === profileId);
  if (!dataset) throw new Error("未知的模拟健康档案。");
  const deviceIds = new Set(dataset.devices.map(d => d.device_id));
  if (Object.values(dataset.samples).some(rows => rows.some(r => r.profile_id !== profileId || (r.device_id !== null && !deviceIds.has(r.device_id)))) || dataset.devices.some(d => d.profile_id !== profileId) || dataset.sources.some(s => s.profile_id !== profileId)) throw new Error("模拟档案的数据归属不一致。");
  return dataset;
}

/** Scope raw input BEFORE grouping, deduplication or interval arithmetic. */
export function analyzeProfileSleep(samples: readonly ProfileSleepSample[], profileId: string, options: SleepOptions) {
  if (!profileId) throw new Error("必须明确指定健康档案。");
  const result = analyzeSleep(samples.filter(s => s.profile_id === profileId), options);
  const episodes = result.episodes.map(e => ({ ...e, profile_id: profileId, totals: { ...e.totals, profile_id: profileId }, segments: e.segments.map(s => ({ ...s, profile_id: profileId })) }));
  const byId = new Map(episodes.map(e => [e.id, e]));
  return {
    ...result, profile_id: profileId,
    samples: result.samples.map(s => ({ ...s, profile_id: profileId })),
    episodes,
    days: result.days.map(d => ({ ...d, profile_id: profileId, episodes: d.episodes.map(e => byId.get(e.id)!) })),
    segments: result.segments.map(s => ({ ...s, profile_id: profileId })),
    issues: result.issues.map(issue => ({ ...issue, profile_id: profileId })),
    totals: { ...result.totals, profile_id: profileId },
  };
}

export function createHealthDemoState(datasets: readonly ProfileDataset[], endingOn: string): HealthDemoState {
  if (datasets.length !== 2 || new Set(datasets.map(d => d.profile.profile_id)).size !== 2) throw new Error("离线演示需要两个独立档案。");
  datasets.forEach(d => requireProfile(datasets, d.profile.profile_id));
  return {
    datasets, selected_profile_id: datasets[0].profile.profile_id, pending_clear_profile_id: null,
    views: Object.fromEntries(datasets.map(d => [d.profile.profile_id, { scenario: "complete", timezone: "Asia/Shanghai", chosen: endingOn, tableOpen: false }])),
  };
}

/** Clears only in-memory synthetic data; never touches files or remote services. */
export function clearProfileData(datasets: readonly ProfileDataset[], profileId: string): readonly ProfileDataset[] {
  requireProfile(datasets, profileId);
  return datasets.map(d => d.profile.profile_id === profileId
    ? { ...d, samples: { complete: [], missing: [], conflict: [], empty: [] }, devices: [], sources: [], updated_at: null }
    : d);
}

export type HealthDemoAction =
  | { type: "switch"; profile_id: string }
  | { type: "view"; profile_id: string; patch: Partial<ProfileView> }
  | { type: "request_clear" | "confirm_clear"; profile_id: string }
  | { type: "cancel_clear" }
  | { type: "restore"; profile_id: string; dataset: ProfileDataset };

export function healthDemoReducer(state: HealthDemoState, action: HealthDemoAction): HealthDemoState {
  if (action.type === "cancel_clear") return { ...state, pending_clear_profile_id: null };
  requireProfile(state.datasets, action.profile_id);
  switch (action.type) {
    case "switch": return { ...state, selected_profile_id: action.profile_id, pending_clear_profile_id: null };
    case "view": return { ...state, views: { ...state.views, [action.profile_id]: { ...state.views[action.profile_id], ...action.patch } } };
    case "request_clear": return action.profile_id === state.selected_profile_id ? { ...state, pending_clear_profile_id: action.profile_id } : state;
    case "confirm_clear": return action.profile_id === state.selected_profile_id && action.profile_id === state.pending_clear_profile_id
      ? { ...state, datasets: clearProfileData(state.datasets, action.profile_id), pending_clear_profile_id: null } : state;
    case "restore": {
      requireProfile([action.dataset], action.profile_id);
      return { ...state, datasets: state.datasets.map(d => d.profile.profile_id === action.profile_id ? action.dataset : d), pending_clear_profile_id: null };
    }
  }
}
