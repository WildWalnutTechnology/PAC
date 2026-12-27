type EdgeAtmosForm = { svg: string; bounds: [number, number, number, number] };
type EdgeAtmosController = {
  readonly node: HTMLDivElement;
  pause: () => void;
  enter: () => Promise<unknown>;
  settle: () => void;
  live: () => void;
  stop: () => void;
};

export function text(text: string): EdgeAtmosForm;

export function stroke(
  path: string,
  width: number,
  options: { bounds: EdgeAtmosForm["bounds"] },
): EdgeAtmosForm;

export function mount(
  element: HTMLElement,
  options: {
    form: EdgeAtmosForm;
    tone: "brand" | "light";
    width: number;
    height: number;
    size?: number;
    x?: number;
    y: number;
    w: number;
    h: number;
    soft?: number;
    spread?: "wide";
    bg: "transparent";
    autoplay: false;
  },
): EdgeAtmosController;
