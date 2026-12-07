import type { SleepSample } from "@/features/health/sleep-model";
import { shiftDate } from "@/features/health/sleep-model";
import type { ProfileDataset } from "./profile-model";

/** Hand-authored synthetic fixture. No export from Health, Auth or a database. */
export const DEMO_ENDING_ON = "2025-02-23";
export const DEMO_UPDATED_AT = "2025-02-23T08:15:00+08:00";
export type DemoScenario = "complete" | "missing" | "conflict" | "empty";

export function demoSamples(scenario: DemoScenario = "complete"): SleepSample[] {
  if (scenario === "empty") return [];
  const samples: SleepSample[] = [];
  [425, 402, 451, 492, 418, 438, 466].forEach((minutes, day) => {
    const date = shiftDate(DEMO_ENDING_ON, day - 6);
    let at = Date.parse(`${shiftDate(date, -1)}T23:00:00+08:00`);
    const first = at;
    const blocks: [string, number][] = [["core", .18], ["deep", .1], ["core", .15], ["awake", 8], ["rem", .08], ["core", .13], ["deep", .09], ["core", .12], ["awake", 11], ["rem", .15]];
    blocks.forEach(([stage, weight], i) => {
      const length = stage === "awake" ? weight * 60000 : Math.round(minutes * 60000 * weight);
      samples.push({ startAt: new Date(at).toISOString(), endAt: new Date(at + length).toISOString(), stage: scenario === "missing" && stage === "rem" ? "unavailable-stage" : stage, source: null, timezone: "Asia/Shanghai", sampleId: `fictional-${day}-${i}` });
      at += length;
    });
    samples.push({ startAt: new Date(first - 15 * 60000).toISOString(), endAt: new Date(at + 10 * 60000).toISOString(), stage: "inBed", source: null, timezone: "Asia/Shanghai", sampleId: `fictional-bed-${day}` });
  });
  samples.push({ ...samples[0] }); // Deliberate resend, for the offline dedup example.
  if (scenario === "conflict") {
    const last = samples.find(s => s.sampleId === "fictional-6-2")!;
    samples.push({ ...last, stage: "awake", source: "fictional-secondary-source", sampleId: "fictional-conflict" });
  }
  return samples;
}

export const DEMO_PROFILE_A = "00000000-0000-4000-8000-00000000000a";
export const DEMO_PROFILE_B = "00000000-0000-4000-8000-00000000000b";

function profileBSamples(scenario: DemoScenario): SleepSample[] {
  if (scenario === "empty") return [];
  const samples: SleepSample[] = [];
  [367, 485, 409, null, 452, 381, 431].forEach((minutes, day) => {
    if (minutes === null) return; // A deliberate missing date belonging only to B.
    const date = shiftDate(DEMO_ENDING_ON, day - 6);
    let at = Date.parse(`${shiftDate(date, -1)}T21:45:00+08:00`);
    const first = at, deep = Math.floor(minutes * .22), rem = Math.floor(minutes * .25), core = minutes - deep - rem;
    const blocks: [string, number][] = [["core", Math.floor(core / 2)], ["deep", deep], ["awake", 12], ["rem", Math.floor(rem / 2)], ["core", core - Math.floor(core / 2)], ["awake", 7], ["rem", rem - Math.floor(rem / 2)]];
    blocks.forEach(([stage, duration], i) => {
      samples.push({ startAt: new Date(at).toISOString(), endAt: new Date(at + duration * 60000).toISOString(), stage: scenario === "missing" && stage === "rem" ? "unavailable-stage" : stage, source: null, timezone: "Asia/Shanghai", sampleId: `fictional-b-${day}-${i}` });
      at += duration * 60000;
    });
    samples.push({ startAt: new Date(first - 10 * 60000).toISOString(), endAt: new Date(at + 15 * 60000).toISOString(), stage: "inBed", source: null, timezone: "Asia/Shanghai", sampleId: `fictional-b-bed-${day}` });
  });
  samples.push({ ...samples[0] });
  if (scenario === "conflict") samples.push({ ...samples.find(s => s.sampleId === "fictional-b-6-0")!, stage: "awake", source: "fictional-b-secondary-source", sampleId: "fictional-b-conflict" });
  return samples;
}

/** Both identities and all device/source records are invented fixtures. */
export function demoProfileDataset(profileId: string): ProfileDataset {
  if (profileId !== DEMO_PROFILE_A && profileId !== DEMO_PROFILE_B) throw new Error("未知的虚构档案。");
  const letter = profileId === DEMO_PROFILE_A ? "A" : "B", deviceId = `fictional-device-${letter}`;
  const makeSamples = profileId === DEMO_PROFILE_A ? demoSamples : profileBSamples;
  const scoped = (scenario: DemoScenario) => makeSamples(scenario).map(s => ({ ...s, profile_id: profileId, device_id: deviceId }));
  return {
    profile: { profile_id: profileId, name: `档案 ${letter}` },
    samples: { complete: scoped("complete"), missing: scoped("missing"), conflict: scoped("conflict"), empty: [] },
    devices: [{ profile_id: profileId, device_id: deviceId, name: `虚构设备 ${letter}`, description: `只属于档案 ${letter} 的模拟上传端，非真实设备。` }],
    sources: [{ profile_id: profileId, source_id: `fictional-source-${letter}`, label: `虚构样本组 ${letter}`, description: profileId === DEMO_PROFILE_A ? "7 天连续虚构样本；真实设备来源未确认。" : "6 天虚构样本，2 月 20 日缺失；真实设备来源未确认。" }],
    updated_at: profileId === DEMO_PROFILE_A ? DEMO_UPDATED_AT : "2025-02-23T09:05:00+08:00",
  };
}

export function demoProfileDatasets(): ProfileDataset[] { return [demoProfileDataset(DEMO_PROFILE_A), demoProfileDataset(DEMO_PROFILE_B)]; }
