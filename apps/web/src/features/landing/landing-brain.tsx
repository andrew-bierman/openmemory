import { OpenMemoryLogo, Skeleton } from "@openmemory/ui";
import {
  type ComponentType,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { BrainGraph3DProps } from "../../brain-graph-3d";
import { DEMO_LINKS, DEMO_NODES } from "./demo-graph";

const EMPTY_KEYS: ReadonlySet<string> = new Set();
const noopHover = () => {};
const noopInspect = async () => {};

function hasWebGL() {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

type Status = "loading" | "ready" | "unavailable";

/** Lazily loads the real 3D Brain renderer for the landing hero (client only). */
function useBrainRenderer() {
  const [Renderer, setRenderer] =
    useState<ComponentType<BrainGraph3DProps> | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  useEffect(() => {
    let mounted = true;
    const load = hasWebGL()
      ? import("../../brain-graph-3d")
      : Promise.reject(new Error("WebGL is unavailable."));
    load
      .then((module) => {
        if (mounted) {
          setRenderer(() => module.BrainGraph3D);
          setStatus("ready");
        }
      })
      .catch(() => {
        if (mounted) {
          setStatus("unavailable");
        }
      });
    return () => {
      mounted = false;
    };
  }, []);
  return { Renderer, status };
}

function useElementSize() {
  const [size, setSize] = useState({ height: 0, width: 0 });
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((element: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!element) {
      return;
    }
    const resize = new ResizeObserver(([entry]) => {
      if (entry) {
        setSize({
          height: Math.round(entry.contentRect.height),
          width: Math.round(entry.contentRect.width),
        });
      }
    });
    resize.observe(element);
    observer.current = resize;
  }, []);
  return [ref, size] as const;
}

/** Live demo of the Brain Atlas on made-up memories; never calls the API. */
export function LandingBrain() {
  const { Renderer, status } = useBrainRenderer();
  const [ref, size] = useElementSize();
  return (
    <div
      aria-label="Interactive Brain Atlas demo"
      className="relative h-full w-full overflow-hidden"
      ref={ref}
      role="img"
    >
      {Renderer && size.width > 0 ? (
        <Renderer
          fitSignal={0}
          hasHighlightFocus={false}
          height={size.height}
          highlightedLinkKeys={EMPTY_KEYS}
          highlightedNodeIds={EMPTY_KEYS}
          isDark
          layoutMode="atlas"
          linkDistance={40}
          linkParticles
          links={DEMO_LINKS}
          nodes={DEMO_NODES}
          onHoverNode={noopHover}
          onInspect={noopInspect}
          repulsionStrength={60}
          selectedMemoryId={null}
          showEdgeLabels={false}
          width={size.width}
        />
      ) : (
        <div className="absolute inset-0 grid place-items-center">
          {status === "unavailable" ? (
            <OpenMemoryLogo size={72} />
          ) : (
            <Skeleton className="size-40 rounded-full bg-zinc-800" />
          )}
        </div>
      )}
    </div>
  );
}
