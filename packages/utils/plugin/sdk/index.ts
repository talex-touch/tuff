import type * as HOOKS from "./hooks/index";

export interface ITouchSDK {
  hooks: typeof HOOKS;
  __hooks: Record<string, unknown>;
}

// Note: Window.$touchSDK is declared in ../preload.ts to avoid duplicate declarations

export * from "./account";
export * from "./box-items";
export * from "./box-sdk";
export * from "./channel";
export * from "./clipboard";
export * from "./cloud-share";
export * from "./cloud-sync";
export * from "./core-box";
export * from "./division-box";
export * from "./feature-sdk";
export {
  createFeaturesManager,
  createSendModeInteraction,
  useFeatures,
  withSendMode,
} from "./features";
export * from "./flow";
export * from "./hooks/index";
export * from "./intelligence";
export * from "./language";
export * from "./launcher-widgets";
export * from "./localization";
export * from "./language";
export * from "./network";

export * from "./meta-sdk";
export * from "./notification";
export * from "./performance";
export * from "./plugin-info";
export * from "./power";
export * from "./quick-ops";
export * from "./quick-actions-sdk";
export * from "./recommend";
export * from "../preferences";
export * from "../../core-box/declarative-view";
export * from "./declarative-ui";
export * from "./secret";
export * from "./screenshot";
export * from "./service/index";
export * from "../../search/semantic-alias-sdk";
export * from "./sqlite";
export * from "./storage";
export * from "./system";
export * from "./temp-files";
export * from "./touch-sdk";
export * from "./types";
export * from "./voice";
export * from "./window/index";
export { createPluginTuffTransport } from "../../transport";
export { CoreBoxEvents, PluginEvents } from "../../transport/events";
