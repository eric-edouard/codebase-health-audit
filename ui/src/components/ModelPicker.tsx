import { useEffect, useRef, useState } from "preact/hooks";
import { isModelBelowFloor } from "../../../src/shared/policy";
import type { DiscoveredModel, DiscoveredProvider } from "../../../src/shared/types";

type Purpose = "scorer" | "broad";

interface ModelPickerProps {
  id: string;
  label: string;
  value: string;
  purpose: Purpose;
  providers: DiscoveredProvider[];
  recommendedId: string | null;
  onChange: (value: string) => void;
}

const formatContext = (n: number) =>
  n >= 1_000_000 ? `${Number((n / 1_000_000).toFixed(1))}M` : `${Math.round(n / 1000)}k`;

function ModelMeta({
  model,
  purpose,
  recommended,
}: {
  model: DiscoveredModel;
  purpose: Purpose;
  recommended: boolean;
}) {
  return (
    <span class="flex flex-wrap items-center gap-1.5 text-[11px] font-medium tabular-nums">
      <span>{model.defaultEffort} effort</span>
      {recommended && <span class="px-1.5 py-px bg-good-500 text-white">Recommended</span>}
      {isModelBelowFloor(model, purpose) && (
        <span class="px-1.5 py-px bg-warn-400 text-warn-950">Too low</span>
      )}
      <span class="px-1.5 py-px bg-stone-200/80 dark:bg-stone-800 text-[var(--fg-muted)]">{model.tier}</span>
      <span class="w-9 text-right text-[var(--fg-muted)]">{formatContext(model.contextWindow)}</span>
    </span>
  );
}

/** Listbox state: open/active index, click-outside, Escape/Tab close, arrow/Home/End navigation. */
function usePicker(count: number, selectedIndex: number, onPick: (index: number) => void) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    listRef.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useEffect(() => {
    if (open)
      listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const openList = () => {
    setActive(Math.max(0, selectedIndex));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  const pick = (index: number) => {
    onPick(index);
    close();
  };
  const onListKey = (e: KeyboardEvent) => {
    const moves: Record<string, number> = {
      ArrowDown: active + 1,
      ArrowUp: active - 1,
      Home: 0,
      End: count - 1,
    };
    const move = moves[e.key];
    if (move !== undefined) setActive(Math.min(count - 1, Math.max(0, move)));
    else if (e.key === "Enter" || e.key === " ") pick(active);
    else if (e.key === "Escape") close();
    else if (e.key === "Tab") setOpen(false);
    else return;
    if (e.key !== "Tab") e.preventDefault();
    e.stopPropagation();
  };
  const onTriggerKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    openList();
  };
  return {
    open,
    active,
    setActive,
    rootRef,
    listRef,
    triggerRef,
    openList,
    close,
    pick,
    onListKey,
    onTriggerKey,
  };
}

/** Square, keyboard-navigable model dropdown grouped by provider, with tier/context/recommended/too-low metadata. */
export function ModelPicker({
  id,
  label,
  value,
  purpose,
  providers,
  recommendedId,
  onChange,
}: ModelPickerProps) {
  const groups = providers.filter((p) => p.installed && p.models.length > 0);
  const options: (DiscoveredModel | null)[] = [null, ...groups.flatMap((p) => p.models)];
  const selectedIndex = options.findIndex((m) => (m?.id ?? "") === value);
  const selected = options[selectedIndex] ?? null;
  const p = usePicker(options.length, selectedIndex, (i) => onChange(options[i]?.id ?? ""));
  const listId = `${id}-list`;
  const tooLow = selected ? isModelBelowFloor(selected, purpose) : false;

  return (
    <div
      ref={p.rootRef}
      class={`relative space-y-1.5 animate-enter ${p.open ? "z-40" : ""}`}
      style={{ "--i": purpose === "broad" ? 2 : 1 }}
    >
      <div id={`${id}-label`} class="section-label">
        {label}
      </div>
      <button
        ref={p.triggerRef}
        id={id}
        key={value}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={p.open}
        aria-controls={listId}
        aria-labelledby={`${id}-label ${id}`}
        onClick={() => (p.open ? p.close() : p.openList())}
        onKeyDown={p.onTriggerKey}
        class={`w-full flex flex-wrap items-center justify-between gap-3 bg-[var(--surface-raised)] px-4 py-3 text-sm text-left hover:bg-stone-100 dark:hover:bg-stone-800/60 transition-colors ${
          tooLow ? "animate-drift ring-2 ring-warn-400" : ""
        }`}
      >
        <span class="truncate font-medium">{selected ? selected.id : "None"}</span>
        <span class="flex items-center gap-3">
          {selected && (
            <ModelMeta model={selected} purpose={purpose} recommended={selected.id === recommendedId} />
          )}
          <span
            aria-hidden="true"
            class={`text-[var(--fg-muted)] transition-transform ${p.open ? "rotate-180" : ""}`}
          >
            ▾
          </span>
        </span>
      </button>
      {p.open && (
        <div
          ref={p.listRef}
          id={listId}
          role="listbox"
          tabIndex={-1}
          aria-labelledby={`${id}-label`}
          aria-activedescendant={`${listId}-${p.active}`}
          onKeyDown={p.onListKey}
          class="absolute z-30 left-0 right-0 top-full mt-1 max-h-80 overflow-y-auto bg-[var(--surface-raised)] shadow-[0_24px_60px_-20px_rgb(15_17_20/0.35)] py-1 animate-enter focus-visible:outline-none"
        >
          <PickerOptions
            picker={p}
            options={options}
            groups={groups}
            listId={listId}
            {...{ purpose, recommendedId, value }}
          />
        </div>
      )}
    </div>
  );
}

function PickerOptions({
  picker,
  options,
  groups,
  listId,
  purpose,
  recommendedId,
  value,
}: {
  picker: ReturnType<typeof usePicker>;
  options: (DiscoveredModel | null)[];
  groups: DiscoveredProvider[];
  listId: string;
  purpose: Purpose;
  recommendedId: string | null;
  value: string;
}) {
  const option = (model: DiscoveredModel | null) => {
    const index = options.indexOf(model);
    const isSelected = (model?.id ?? "") === value;
    return (
      // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard selection is handled by the parent listbox
      <div
        key={model?.id ?? "none"}
        id={`${listId}-${index}`}
        role="option"
        tabIndex={-1}
        aria-selected={isSelected}
        data-index={index}
        onMouseEnter={() => picker.setActive(index)}
        onClick={() => picker.pick(index)}
        class={`flex flex-wrap items-center justify-between gap-3 px-4 py-2 text-sm cursor-pointer ${
          picker.active === index ? "bg-stone-100 dark:bg-stone-800/70" : ""
        } ${isSelected ? "font-semibold" : ""}`}
      >
        <span class="truncate">{model ? model.id : "None"}</span>
        {model && <ModelMeta model={model} purpose={purpose} recommended={model.id === recommendedId} />}
      </div>
    );
  };
  return (
    <>
      {option(null)}
      {groups.map((g) => (
        // biome-ignore lint/a11y/useSemanticElements: ARIA listbox option groups must be role="group", not <fieldset>
        <div key={g.provider} role="group" aria-label={g.displayName ?? g.provider}>
          <div class="px-4 pt-3 pb-1 section-label">
            {g.displayName ?? g.provider} <span class="font-normal">· {g.cli}</span>
          </div>
          {g.models.map(option)}
        </div>
      ))}
    </>
  );
}
