import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";

type EmojiCatalog = {
  categories: readonly string[];
  items: readonly (readonly [string, string, number])[];
};

const FALLBACK_CATALOG: EmojiCatalog = {
  categories: ["常用"],
  items: ["⭐", "✅", "📚", "🧩", "🎁", "🏅", "✨", "🌱", "🧹", "🏃", "❤️", "🎯"].map((emoji) => [emoji, emoji, 0] as const)
};

let cachedCatalog: EmojiCatalog | null = null;
let catalogPromise: Promise<EmojiCatalog> | null = null;

async function loadEmojiCatalog(): Promise<EmojiCatalog> {
  if (cachedCatalog) return cachedCatalog;
  if (!catalogPromise) {
    catalogPromise = import("../lib/emojiData")
      .then((mod) => {
        cachedCatalog = { categories: mod.EMOJI_CATEGORIES, items: mod.EMOJI_ITEMS };
        return cachedCatalog;
      })
      .catch(() => {
        catalogPromise = null;
        return FALLBACK_CATALOG;
      });
  }
  return catalogPromise;
}

const MAX_RENDERED_ITEMS = 160;

export function EmojiSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [catalog, setCatalog] = useState<EmojiCatalog | null>(cachedCatalog);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeCategory, setActiveCategory] = useState(0);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || catalog) return;
    let cancelled = false;
    setLoading(true);
    loadEmojiCatalog()
      .then((loaded) => {
        if (!cancelled) setCatalog(loaded);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, catalog]);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    if (open) document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [open]);

  const filtered = useMemo(() => {
    if (!catalog) return [];
    const keyword = query.trim().toLowerCase();
    if (keyword) {
      return catalog.items
        .filter(([emoji, name]) => emoji.includes(keyword) || name.includes(keyword))
        .slice(0, MAX_RENDERED_ITEMS);
    }
    return catalog.items
      .filter(([, , catIdx]) => catIdx === activeCategory)
      .slice(0, MAX_RENDERED_ITEMS);
  }, [catalog, activeCategory, query]);

  return (
    <div className="emoji-select" ref={ref}>
      <button type="button" className="emoji-trigger" onClick={() => setOpen(!open)}>
        <span className="emoji">{value || "⭐"}</span>
      </button>
      {open && (
        <div className="emoji-picker">
          <div className="emoji-picker-head">
            <span>选择符号</span>
            <button type="button" className="icon" onClick={() => setOpen(false)}><X size={16} /></button>
          </div>
          <div style={{ padding: "0.35rem 0.5rem" }}>
            <input
              type="search"
              placeholder="搜索英文名或符号，如 star / book"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{ width: "100%" }}
            />
          </div>
          {catalog && !query.trim() && (
            <div className="tabs" style={{ padding: "0 0.5rem 0.35rem", flexWrap: "wrap", gap: "0.25rem" }}>
              {catalog.categories.map((label, idx) => (
                <button
                  key={label}
                  type="button"
                  className={activeCategory === idx ? "active" : ""}
                  style={{ fontSize: "0.78rem", padding: "0.2rem 0.45rem" }}
                  onClick={() => setActiveCategory(idx)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <div className="emoji-grid">
            {loading ? (
              <span className="empty">加载中...</span>
            ) : filtered.length ? (
              filtered.map(([emoji, name]) => (
                <button
                  key={emoji}
                  type="button"
                  className={emoji === value ? "active" : ""}
                  onClick={() => { onChange(emoji); setOpen(false); }}
                  title={name}
                >
                  {emoji}
                </button>
              ))
            ) : (
              <span className="empty">未找到匹配符号</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
