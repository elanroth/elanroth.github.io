import type { ComponentType } from "react";
import type { SkinId } from "./SkinPicker";
import type { SkinProps } from "./shared/SkinProps";
import SkinA from "./SkinA_Realistic";
import SkinB from "./SkinB_Forge";

export const SKINS: Record<SkinId, ComponentType<SkinProps>> = {
  A: SkinA,
  B: SkinB,
};
