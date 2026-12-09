import { IconAngle, IconBoxAlignRight, IconCircle, IconEqual, IconLine, IconLineDashed, IconPoint, IconSquareDot, IconZoomIn, IconZoomOut, IconZoomReset } from "@tabler/icons-react";
import type { ComponentType, KeyboardEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { useTheme } from "@/shared/hooks/useTheme";
import { useCopy } from "@/features/tutor/workspace/WorkspaceCopy";
import type { BlockProps } from "@/features/tutor/workspace/types";
import type { Block, GeometryTool } from "@/shared/api/types";
import styles from "./Board.module.css";

type GeoBlock = Extract<Block, { type: "geometry" }>;
// Only the slice of JSXGraph we use.
type El = {
  on: (ev: string, f: (e?: unknown) => void) => void;
  elType?: string;
  label?: { setAttribute: (a: object) => void };
  setAttribute: (a: object) => void;
};
type Board = {
  create: (type: string, args: unknown[], attrs?: object) => El;
  on: (ev: string, f: (e: unknown) => void) => void;
  getAllObjectsUnderMouse: (e: unknown) => unknown[];
  getUsrCoordsOfMouse: (e: unknown) => number[];
  objectsList: El[];
  update: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  zoom100: () => void;
};

const ICONS: Record<GeometryTool, ComponentType<{ size?: number; stroke?: number }>> = {
  point: IconPoint,
  segment: IconLineDashed,
  line: IconLine,
  circle: IconCircle,
  midpoint: IconSquareDot,
  perpendicular: IconBoxAlignRight,
  parallel: IconEqual,
  angle: IconAngle,
};
// Points to collect per tool; perpendicular/parallel take a line (2 defining points) then a point.
const NEED: Record<GeometryTool, number> = { point: 0, segment: 2, line: 2, circle: 2, midpoint: 2, perpendicular: 3, parallel: 3, angle: 3 };

const cssVar = (el: Element, name: string) => getComputedStyle(el).getPropertyValue(name).trim();

// A static figure is only looked at, so it may be moved and zoomed. On touch, one finger still scrolls the page
// (browserPan), two fingers move the figure and a pinch zooms; with a mouse, drag moves it and Shift+wheel zooms,
// so a plain wheel keeps scrolling the page. Zoom stays between half and eight times the first view.
const STATIC_VIEW = {
  browserPan: true,
  pan: { enabled: true, needShift: false, needTwoFingers: true },
  zoom: { wheel: true, needShift: true, pinch: true, min: 0.5, max: 8 },
};

// An angle's wedge: the accent, faint, so the figure under it stays readable.
const ANGLE_FILL = { fillOpacity: 0.14, highlightFillOpacity: 0.14 };

export function staticFrame(points: { x: number; y: number }[]): { box: [x0: number, y1: number, x1: number, y0: number]; ratio: number } {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minx = Math.min(...xs);
  const maxx = Math.max(...xs);
  const miny = Math.min(...ys);
  const maxy = Math.max(...ys);
  const span = Math.max(maxx - minx, maxy - miny);
  const pad = Math.max(0.12 * span, 1);
  const x0 = minx - pad;
  const x1 = maxx + pad;
  const y0 = miny - pad;
  const y1 = maxy + pad;
  const w = x1 - x0;
  const h = y1 - y0;
  return { box: [x0, y1, x1, y0], ratio: Math.min(4, Math.max(1, w / h)) };
}

function nextName(used: Set<string>) {
  for (let i = 0; i < 26; i++) {
    const n = String.fromCharCode(65 + i);
    if (!used.has(n)) return n;
  }
  let i = 1;
  while (used.has(`A${i}`)) i++;
  return `A${i}`;
}

export function Geometry({ block, ctx }: BlockProps<GeoBlock>) {
  const copy = useCopy();
  const isStatic = block.tools.length === 0;
  const frame = isStatic ? staticFrame(block.points) : null;
  const box = useRef<HTMLDivElement>(null);
  const boardRef = useRef<Board | null>(null); // the live board, for the zoom buttons
  const [error, setError] = useState<Error | null>(null);
  const [tool, setTool] = useState<GeometryTool | null>(null);
  const [picks, setPicks] = useState<string[]>([]);
  if (error) throw error; // BlockBoundary reports render_error

  // Board handlers are bound once per board, so they read live state through this ref.
  const theme = useTheme();
  const recolor = useRef<(() => void) | null>(null); // set while a board exists
  useEffect(() => recolor.current?.(), [theme]);

  const live = useRef({ tool, picks, ctx, block });
  useEffect(() => {
    live.current = { tool, picks, ctx, block };
  });
  const act = useRef<{ point: (n: string, e?: unknown) => void; line: (a: string, b: string, e?: unknown) => void; board: (e: unknown) => void } | null>(null);
  const select = (t: GeometryTool | null) => {
    setTool(t);
    setPicks([]);
  };

  useEffect(() => {
    let dead = false;
    let b: Board | null = null;
    let freeBoard: ((b: Board) => void) | undefined;
    const pts = new Map<string, El>();
    const names = new Set<string>();
    import("jsxgraph")
      .then(({ default: JXG }) => {
        if (dead || !box.current) return;
        // Read on every use, not once: what the student draws after a theme switch must match the new theme.
        const ink = () => {
          const [text, accent] = ["--text", "--accent"].map((n) => cssVar(box.current!, n));
          return { text, accent };
        };
        let boundingbox: [number, number, number, number];
        if (isStatic) {
          boundingbox = staticFrame(block.points).box;
        } else {
          const xs = block.points.map((p) => p.x);
          const ys = block.points.map((p) => p.y);
          const pad = 2;
          const [x0, x1] = [Math.min(...xs, 0) - pad, Math.max(...xs, 0) + pad];
          const [y0, y1] = [Math.min(...ys, 0) - pad, Math.max(...ys, 0) + pad];
          boundingbox = [x0, y1, x1, y0];
        }
        b = JXG.JSXGraph.initBoard(box.current, { boundingbox, axis: false, grid: false, showCopyright: false, showNavigation: false, keepaspectratio: true, ...(isStatic ? STATIC_VIEW : {}) }) as unknown as Board;
        const board = b;
        boardRef.current = board;
        freeBoard = (x) => JXG.JSXGraph.freeBoard(x as never);
        const paint = () => {
          const { accent } = ink();
          return { strokeColor: accent, highlightStrokeColor: accent, strokeWidth: 2 };
        };
        // The colours were read once, so a theme switch repaints every element in place: the student's own
        // constructions stay.
        recolor.current = () => {
          if (!box.current) return;
          const { text: t, accent: a } = ink();
          for (const el of board.objectsList) {
            const stroke = { strokeColor: a, highlightStrokeColor: a };
            if (el.elType === "point" || el.elType === "midpoint") el.setAttribute({ ...stroke, fillColor: a, highlightFillColor: a });
            else if (el.elType === "angle") el.setAttribute({ ...stroke, fillColor: a, highlightFillColor: a, ...ANGLE_FILL });
            else el.setAttribute(stroke);
            el.label?.setAttribute({ strokeColor: t });
          }
          board.update();
        };
        const lineEl = (kind: string, a: string, c: string, attrs: object = {}) => {
          const el = board.create(kind, [pts.get(a), pts.get(c)], { ...paint(), ...(isStatic ? { fixed: true, highlight: false } : {}), ...attrs });
          if (!isStatic) el?.on("down", (e) => act.current?.line(a, c, e));
          return el;
        };
        const makePoint = (name: string, args: unknown[], kind = "point") => {
          names.add(name);
          const { text, accent } = ink();
          const el = board.create(kind, args, { name, fixed: true, size: 5, fillColor: accent, strokeColor: accent, highlightFillColor: accent, highlightStrokeColor: accent, label: { strokeColor: text }, ...(isStatic ? { highlight: false } : {}) });
          pts.set(name, el);
          if (!isStatic) el?.on("down", (e) => act.current?.point(name, e));
          return el;
        };
        block.points.forEach((p) => makePoint(p.id, [p.x, p.y]));
        let labelledSegments = 0;
        block.segments?.forEach((segment) => {
          const { a, c, label, arrow } = Array.isArray(segment)
            ? { a: segment[0], c: segment[1], label: undefined, arrow: undefined }
            : { a: segment.points[0], c: segment.points[1], label: segment.label, arrow: segment.arrow };
          const below = label ? labelledSegments++ % 2 === 1 : false;
          lineEl("segment", a, c, {
            ...(label ? { name: label, withLabel: true, label: { position: "middle", offset: [0, below ? -10 : 10], anchorX: "middle", ...(below ? { anchorY: "top" } : {}), strokeColor: ink().text } } : {}),
            ...(arrow ? { lastArrow: true } : {}),
          });
        });
        block.circles?.forEach((c) => board.create("circle", [pts.get(c.center), pts.get(c.through)], { ...paint(), ...(isStatic ? { fixed: true, highlight: false } : {}) }));

        const done = (type: GeometryTool, deps: string[]) => {
          live.current.ctx.report("construction_made", { block_id: live.current.block.id, type, deps });
          live.current.picks = [];
          setPicks([]);
        };
        const build = (t: GeometryTool, d: string[]) => {
          const [p1, p2, p3] = d.map((n) => pts.get(n));
          if (t === "segment" || t === "line") lineEl(t, d[0], d[1]);
          else if (t === "circle") board.create("circle", [p1, p2], paint());
          else if (t === "midpoint") makePoint(nextName(names), [p1, p2], "midpoint");
          else if (t === "angle") board.create("angle", [p1, p2, p3], { ...paint(), name: "", fillColor: ink().accent, highlightFillColor: ink().accent, ...ANGLE_FILL });
          else {
            // perpendicular/parallel: derive the helper line from the two defining points, then apply it to the third.
            const base = board.create("line", [p1, p2], { visible: false });
            board.create(t, [base, p3], paint());
          }
        };
        const push = (name: string, isLine?: [string, string]) => {
          const { tool: t, picks: cur } = live.current;
          if (!t || t === "point") return;
          const lineTool = t === "perpendicular" || t === "parallel";
          let next: string[];
          if (isLine) {
            if (!lineTool || cur.length) return;
            next = [...isLine];
          } else {
            if (lineTool ? cur.length !== 2 : cur.includes(name)) return;
            next = [...cur, name];
          }
          if (next.length < NEED[t]) {
            live.current.picks = next;
            setPicks(next);
          } else {
            build(t, next);
            done(t, next);
          }
        };
        // JSXGraph fires "down" on every element under the pointer; one pointer event may act once, and a point beats a line.
        const used = new WeakSet<object>();
        const take = (e: unknown) => {
          if (typeof e !== "object" || !e) return true;
          if (used.has(e)) return false;
          used.add(e);
          return true;
        };
        const seen = (e: unknown) => typeof e === "object" && !!e && used.has(e);
        act.current = {
          point: (n, e) => take(e) && push(n),
          line: (a, c, e) => {
            if (seen(e)) return;
            // Let point handlers of the same event run first (student points are created after segments).
            queueMicrotask(() => take(e) && !dead && push("", [a, c]));
          },
          board: (e) => {
            // Runs after the element handlers; consume the event only when it creates a point, so a deferred line pick survives.
            if (seen(e) || live.current.tool !== "point" || board.getAllObjectsUnderMouse(e).length || !take(e)) return;
            const [x, y] = board.getUsrCoordsOfMouse(e);
            makePoint(nextName(names), [x, y]);
            done("point", []);
          },
        };
        if (!isStatic) board.on("down", (e) => act.current?.board(e));
      })
      .catch((e) => !dead && setError(e instanceof Error ? e : new Error(String(e))));
    return () => {
      dead = true;
      recolor.current = null;
      boardRef.current = null;
      if (b && freeBoard) freeBoard(b);
      act.current = null;
      select(null);
    };
  }, [block, isStatic]);

  const lineTool = tool === "perpendicular" || tool === "parallel";
  const status = !tool
    ? copy.geoIdle
    : tool === "point"
      ? copy.geoClickBoard
      : lineTool
        ? picks.length === 0
          ? copy.geoPickLine
          : copy.geoPickPoints(1)
        : copy.geoPickPoints(NEED[tool] - picks.length);

  return (
    <div className={styles.wrap} onKeyDown={(e: KeyboardEvent) => e.key === "Escape" && select(null)}>
      {!isStatic && <div className={styles.toolbar} role="group" aria-label={copy.geoToolbar}>
        {block.tools.map((t) => {
          const Icon = ICONS[t];
          return (
            <button key={t} type="button" className={styles.tool} aria-pressed={tool === t} onClick={() => select(tool === t ? null : t)}>
              <Icon size={20} stroke={2} aria-hidden="true" />
              {copy.geoTools[t]}
            </button>
          );
        })}
      </div>}
      <div className={styles.frame}>
        <div ref={box} className={styles.board} style={frame ? { aspectRatio: String(frame.ratio) } : undefined} role="group" aria-label={copy.geoBoard(block.points.map((p) => p.id))} />
        <div className={styles.zoom} role="group" aria-label={copy.geoZoom}>
          {([["in", IconZoomIn, copy.geoZoomIn], ["out", IconZoomOut, copy.geoZoomOut], ["reset", IconZoomReset, copy.geoZoomReset]] as const).map(([kind, Icon, label]) => (
            <button key={kind} type="button" className={styles.zoomButton} aria-label={label} title={label}
              onClick={() => {
                const board = boardRef.current;
                if (kind === "in") board?.zoomIn();
                else if (kind === "out") board?.zoomOut();
                else board?.zoom100();
              }}>
              <Icon size={20} stroke={2} aria-hidden="true" />
            </button>
          ))}
        </div>
      </div>
      {!isStatic && <p className={styles.status} role="status" aria-live="polite">
        {status}
      </p>}
    </div>
  );
}
