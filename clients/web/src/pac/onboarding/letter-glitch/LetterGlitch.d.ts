import type { CSSProperties, HTMLAttributes, ReactElement } from "react";

export type ClickEffect = "tear" | "burst" | "none";

export interface LetterGlitchProps extends Omit<HTMLAttributes<HTMLDivElement>, "style"> {
  glitchColors?: string[];
  baseColor?: string;
  characters?: string;
  fontFamily?: string;
  fontSize?: number;
  spacing?: number;
  density?: number;
  baseOpacity?: number;
  glitchAmount?: number;
  speed?: number;
  scrollSpeed?: number;
  smooth?: boolean;
  interactive?: boolean;
  cursorRadius?: number;
  clickEffect?: ClickEffect;
  flow?: number;
  edgeFade?: number;
  centerFade?: number;
  intro?: boolean;
  lightMode?: boolean;
  backgroundColor?: string;
  dpr?: number;
  style?: CSSProperties;
}

export default function LetterGlitch(props: LetterGlitchProps): ReactElement;
