import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";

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
  const searchRef = useRef<HTMLInputElement>(null);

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
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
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

  const currentEmoji = value || "⭐";

  const modal = open ? (
    <div
      className="emoji-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="选择符号"
      onClick={() => setOpen(false)}
    >
      <div className="emoji-modal" onClick={(e) => e.stopPropagation()}>
        <div className="emoji-modal-head">
          <span className="emoji-current" aria-hidden="true">{currentEmoji}</span>
          <label className="emoji-search">
            <Search size={16} aria-hidden="true" />
            <input
              ref={searchRef}
              type="text"
              placeholder="搜索符号或英文名，如 star / book"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query ? (
              <button
                type="button"
                className="emoji-search-clear"
                aria-label="清空搜索"
                onClick={() => { setQuery(""); searchRef.current?.focus(); }}
              >
                <X size={13} />
              </button>
            ) : <span />}
          </label>
          <button
            type="button"
            className="icon emoji-close"
            aria-label="关闭符号选择器"
            onClick={() => setOpen(false)}
          >
            <X size={18} />
          </button>
        </div>

        {catalog && !query.trim() && (
          <div className="emoji-cat-bar" role="tablist" aria-label="符号分类">
            {catalog.categories.map((label, idx) => (
              <button
                key={label}
                type="button"
                role="tab"
                aria-selected={activeCategory === idx}
                className={activeCategory === idx ? "active" : ""}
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
                onClick={() => {
                  onChange(emoji);
                  setOpen(false);
                }}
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
    </div>
  ) : null;

  return (
    <div className="emoji-select">
      <button
        type="button"
        className="emoji-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span aria-hidden="true">{currentEmoji}</span>
        <span className="emoji-trigger-hint">更换</span>
      </button>
      {modal && (typeof document !== "undefined" ? createPortal(modal, document.body) : modal)}
    </div>
  );
}
