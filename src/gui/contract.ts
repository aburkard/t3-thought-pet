import type { BubbleFont, BubbleMode, MoodId, PetSize, TraceFrequency } from "../core/types.js";
export interface FloatingPetAction {
  type: string;
  value?: string;
  x?: number;
  y?: number;
}
export interface FloatingPetSync {
  enabled: boolean;
  svgHtml: string;
  accentColor: string;
  petPx: number;
  name: string;
  mood: MoodId;
  dim: boolean;
  poked: boolean;
  demoRunning: boolean;
  eyeTracking: boolean;
  bubbleFont: BubbleFont;
  bubble: {
    kind: BubbleMode;
    quote: string | null;
    roast: string | null;
    status: string | null;
  } | null;
  posX: number;
  posY: number;
  menu: {
    character: string;
    bubbleMode: BubbleMode;
    traceFrequency: TraceFrequency;
    bubbleFont: BubbleFont;
    size: PetSize;
    demoRunning: boolean;
    characters: { id: string; name: string; tag: string }[];
  };
}
