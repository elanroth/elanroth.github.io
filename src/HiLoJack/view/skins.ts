import type { ComponentType } from "react";
import type { SkinId } from "./SkinPicker";
import type { SkinProps } from "./shared/SkinProps";
import SkinB from "./SkinB_Forge";

export const SKINS: Record<SkinId, ComponentType<SkinProps>> = {
  B: SkinB,
};
