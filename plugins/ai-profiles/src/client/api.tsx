/**
 * ai-profiles' window entry: the Profiles page. It reaches subscriptions only
 * through its own server functions, which pass on to `agent-proxy`.
 */
export { Profiles } from "./pages/profiles";

import { append } from "@tokamaq/sdk/client";
import * as ai from "plugin:ai/client";
import * as chat from "plugin:chat/client";
import {
  IdleThreadProfile,
  PickerProfileStatus,
  ProfileSwitcher,
  ThreadProfile,
} from "./ui/thread-profile";

export const ComposerProfile = append(ai.find("profileSlot"), ProfileSwitcher);
export const ProfileStatus = append(ai.find("statusExtras"), PickerProfileStatus);
export const WorkingProfile = append(ai.find("detailExtras"), ThreadProfile);
export const IdleProfile = append(chat.find("detail"), IdleThreadProfile, {
  when: (row) => !ai.hasLiveThreadDetail(row.thread._id),
});
