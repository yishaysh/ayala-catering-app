import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MenuItem, Category } from '../types';
import { useStore, getSuggestedQuantity, translations, getLocalizedItem } from '../store';
import {
  Info,
  Star,
  Plus,
  Search,
  UtensilsCrossed,
  ShieldAlert,
  Filter,
  X,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import {
  isPlaceholderImageUrl,
  toCloudinaryOptimizedImageUrl,
  buildCloudinaryImageSrcSet,
} from '../../shared/media';
import { DIETARY_DISCLAIMER, DIETARY_TAG_OPTIONS } from '../../shared/config';
import { AccessibleModal } from './AccessibleModal';
import { DishModalPage, hasHebrewChars, isNonFoodExtra } from './DishModalPage';
import {
  DEFAULT_PEEK_GAP_PX,
  DEFAULT_PEEK_PAGE_WIDTH_RATIO,
  getAllDishesNavList,
  getRestTransformCss,
  usePagerSwipe,
  type PagerSwipeDebugEvent,
} from '../hooks/usePagerSwipe';
import { api } from '../lib/api';

interface MenuGridProps {
  items: MenuItem[];
}

const CATEGORY_ORDER: Category[] = [
  'Salads',
  'Cold Platters',
  'Sandwiches',
  'Dips',
  'Main Courses',
  'Pastries',
  'Desserts',
  'Picnic Baskets',
  'Extras',
];

const isValidHttpMediaUrl = (url?: string): boolean => {
  if (!url || isPlaceholderImageUrl(url)) return false;
  return (
    url.startsWith('http://') ||
    url.startsWith('https://') ||
    url.startsWith('data:') ||
    url.startsWith('blob:')
  );
};

export const MenuGrid: React.FC<MenuGridProps> = ({ items }) => {
  const { addToCart, adultCount, childCount, language, calculationSettings, cart, appConfig } =
    useStore();
  const isHe = language === 'he';
  const t = translations[language] || translations.he;
  const totalGuests = adultCount + childCount;

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDietary, setSelectedDietary] = useState<string[]>([]);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  const [openDishId, setOpenDishId] = useState<string | null>(null);
  const [openDishFallback, setOpenDishFallback] = useState<MenuItem | null>(null);
  const [addQuantity, setAddQuantity] = useState(1);
  const [notes, setNotes] = useState('');
  const [selectedMods, setSelectedMods] = useState<string[]>([]);
  const [isZoomed, setIsZoomed] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const isSwipeDebug = useMemo(
    () =>
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('debugswipe') === '1',
    []
  );
  const [debugSwipeInfo, setDebugSwipeInfo] = useState<PagerSwipeDebugEvent | null>(null);

  const activeScrollRef = useRef<HTMLDivElement>(null);
  const activeTitleRef = useRef<HTMLHeadingElement>(null);

  // Filter menu items cleanly from explicit metadata + localized search
  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (q) {
        const hay = `${item.name} ${item.name_en || ''} ${item.description || ''} ${item.description_en || ''
          } ${(item.tags || []).join(' ')} ${(item.dietary_tags || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }

      if (selectedDietary.length > 0) {
        const tags = new Set<string>([
          ...(item.dietary_tags || []),
          ...(item.tags || []),
          ...(item.allergen_info?.can_prepare_without || []),
        ]);
        const matchesAll = selectedDietary.every((tag) => tags.has(tag));
        if (!matchesAll) return false;
      }
      return true;
    });
  }, [items, searchQuery, selectedDietary]);

  const groupedItems = useMemo(() => {
    const groups: Partial<Record<Category, MenuItem[]>> = {};
    filteredItems.forEach((item) => {
      if (!groups[item.category]) groups[item.category] = [];
      groups[item.category]?.push(item);
    });
    return groups;
  }, [filteredItems]);

  // Discover only dietary tags that actually exist on items so filter pills stay honest & useful
  const availableFilterTags = useMemo(() => {
    const present = new Set<string>();
    items.forEach((item) => {
      (item.dietary_tags || []).forEach((tag) => present.add(tag));
      (item.tags || []).forEach((tag) => present.add(tag));
    });
    return DIETARY_TAG_OPTIONS.filter(
      (opt) => present.has(opt.id) || ['vegetarian', 'vegan', 'gluten_free_option'].includes(opt.id)
    );
  }, [items]);

  const itemToAdd = useMemo(() => {
    if (!openDishId) return null;
    return items.find((i) => i.id === openDishId) ?? openDishFallback;
  }, [items, openDishId, openDishFallback]);

  const {
    items: navItems,
    currentIndex,
    prevItem,
    nextItem,
  } = useMemo(
    () => getAllDishesNavList(groupedItems, CATEGORY_ORDER, itemToAdd),
    [groupedItems, itemToAdd]
  );

  const getCategoryLabel = useCallback(
    (cat: Category): string => (t.categories as Record<string, string>)[cat] || cat,
    [t]
  );

  const hasPrev = Boolean(prevItem);
  const hasNext = Boolean(nextItem);
  const enablePeek = navItems.length > 1;
  const pageWidthRatio = enablePeek ? DEFAULT_PEEK_PAGE_WIDTH_RATIO : 1;
  const gapPx = enablePeek ? DEFAULT_PEEK_GAP_PX : 0;
  const canNavigate = Boolean(itemToAdd) && !isZoomed && navItems.length > 1;

  const getDefaultQuantityForItem = useCallback(
    (item: MenuItem) =>
      totalGuests > 0
        ? getSuggestedQuantity(item, adultCount, childCount, calculationSettings, cart)
        : 1,
    [totalGuests, adultCount, childCount, calculationSettings, cart]
  );

  const resetDishModalState = useCallback(
    (item: MenuItem) => {
      setAddQuantity(getDefaultQuantityForItem(item));
      setNotes('');
      setSelectedMods([]);
      setIsZoomed(false);
      if (activeScrollRef.current) {
        activeScrollRef.current.scrollTop = 0;
      }
    },
    [getDefaultQuantityForItem]
  );

  const openAddModal = (item: MenuItem) => {
    resetDishModalState(item);
    setLiveAnnouncement('');
    setOpenDishId(item.id);
    setOpenDishFallback(item);
  };

  const closeDishModal = useCallback(() => {
    setOpenDishId(null);
    setOpenDishFallback(null);
    setIsZoomed(false);
    setLiveAnnouncement('');
  }, []);

  const handleNavigateDish = useCallback(
    (direction: 'prev' | 'next') => {
      const target = direction === 'next' ? nextItem : prevItem;
      if (!target) return;
      const targetIdx = navItems.findIndex((i) => i.id === target.id);
      resetDishModalState(target);
      setOpenDishId(target.id);
      setOpenDishFallback(target);
      const localName = getLocalizedItem(target, language).name;
      if (targetIdx >= 0 && navItems.length > 1) {
        setLiveAnnouncement(
          isHe
            ? `מציג כעת: ${localName}, ${targetIdx + 1} מתוך ${navItems.length}`
            : `Now showing: ${localName}, ${targetIdx + 1} of ${navItems.length}`
        );
      } else {
        setLiveAnnouncement(isHe ? `מציג כעת: ${localName}` : `Now showing: ${localName}`);
      }
      window.requestAnimationFrame(() => {
        if (activeScrollRef.current) {
          activeScrollRef.current.scrollTop = 0;
        }
        activeTitleRef.current?.focus({ preventScroll: true });
      });
    },
    [nextItem, prevItem, navItems, resetDishModalState, language, isHe]
  );

  const { viewportRef, trackRef, isAnimating, triggerSlide, pointerHandlers } = usePagerSwipe({
    enabled: canNavigate,
    isRtl: isHe,
    hasPrev,
    hasNext,
    pageWidthRatio,
    gapPx,
    enableFirstTimeNudge: enablePeek,
    onNavigate: handleNavigateDish,
    onDebugEvent: isSwipeDebug ? setDebugSwipeInfo : undefined,
  });

  // Keyboard ArrowLeft / ArrowRight dish navigation when modal is open and zoom is closed
  useEffect(() => {
    if (!canNavigate) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isAnimating) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;

      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl) {
        const tag = activeEl.tagName;
        if (
          tag === 'TEXTAREA' ||
          tag === 'INPUT' ||
          tag === 'SELECT' ||
          activeEl.isContentEditable
        ) {
          return;
        }
      }

      if (isHe) {
        if (e.key === 'ArrowLeft' && hasNext) {
          e.preventDefault();
          triggerSlide('next');
        } else if (e.key === 'ArrowRight' && hasPrev) {
          e.preventDefault();
          triggerSlide('prev');
        }
      } else {
        if (e.key === 'ArrowRight' && hasNext) {
          e.preventDefault();
          triggerSlide('next');
        } else if (e.key === 'ArrowLeft' && hasPrev) {
          e.preventDefault();
          triggerSlide('prev');
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [canNavigate, isAnimating, isHe, hasPrev, hasNext, triggerSlide]);

  // Prefetch adjacent dish hero images so swiping reveals crisp imagery immediately
  useEffect(() => {
    if (!itemToAdd || typeof Image === 'undefined') return;
    [prevItem, nextItem].forEach((neighbor) => {
      if (neighbor && isValidHttpMediaUrl(neighbor.image_url) && neighbor.image_url) {
        const img = new Image();
        img.src = toCloudinaryOptimizedImageUrl(neighbor.image_url, 960);
      }
    });
  }, [itemToAdd, prevItem, nextItem]);

  const handleConfirmAdd = () => {
    if (!itemToAdd) return;
    addToCart(itemToAdd, addQuantity, notes, selectedMods);
    closeDishModal();
  };

  const toggleMod = (mod: string) => {
    setSelectedMods((prev) =>
      prev.includes(mod) ? prev.filter((m) => m !== mod) : [...prev, mod]
    );
  };

  const toggleDietaryFilter = (id: string) => {
    setSelectedDietary((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      api.trackEvent('menu_search_or_filter', {
        filter_count: next.length,
        has_query: searchQuery.trim().length > 0,
      });
      return next;
    });
  };

  const getUnitName = (type: string) => {
    if (type === 'tray') return t.tray;
    if (type === 'liter') return t.liter;
    if (type === 'unit') return t.unit;
    if (type === 'weight') return t.weight;
    return type;
  };

  const formatServingLabel = (item: MenuItem): string => {
    if (isNonFoodExtra(item)) {
      return isHe ? 'פריט נלווה להגשה' : 'Serving accessory';
    }
    if (item.serves_min === item.serves_max) {
      if (item.serves_min === 1) {
        return isHe ? 'מתאים לסועד אחד' : 'Serves 1 person';
      }
      return isHe
        ? `מתאים ל-${item.serves_min} סועדים`
        : `Serves ${item.serves_min} people`;
    }
    return isHe
      ? `מתאים ל-${item.serves_min}–${item.serves_max} סועדים`
      : `Serves ${item.serves_min}–${item.serves_max} people`;
  };

  const renderDishMedia = (item: MenuItem, localName: string, large: boolean = false) => {
    const showPlaceholder = !isValidHttpMediaUrl(item.image_url) || failedImages[item.id];
    if (showPlaceholder || !item.image_url) {
      return (
        <div className="w-full h-full flex flex-col items-center justify-center bg-themeBg text-themeText/70 p-3 text-center gap-1.5 border-b border-themeText/10">
          <UtensilsCrossed size={large ? 36 : 26} className="text-themePrimary/70" aria-hidden="true" />
          <span className="text-xs font-bold">
            {isHe ? 'תמונה תעלה בקרוב' : 'Photo coming soon'}
          </span>
        </div>
      );
    }

    const optimizedSrc = toCloudinaryOptimizedImageUrl(item.image_url, large ? 960 : 640);
    const srcSet = buildCloudinaryImageSrcSet(
      item.image_url,
      large ? [640, 960] : [360, 640]
    );

    return (
      <img
        src={optimizedSrc}
        srcSet={srcSet}
        sizes={large ? '(max-width: 768px) 100vw, 520px' : '(max-width: 768px) 50vw, 25vw'}
        alt={localName}
        loading={large ? 'eager' : 'lazy'}
        decoding="async"
        draggable={false}
        style={{ WebkitTouchCallout: 'none', WebkitUserDrag: 'none' } as React.CSSProperties}
        onError={() =>
          setFailedImages((prev) => ({
            ...prev,
            [item.id]: true,
          }))
        }
        className={`w-full h-full object-cover select-none ${large ? '' : 'transition-transform duration-500 group-hover:scale-105'
          }`}
      />
    );
  };

  return (
    <>
      <div id="menu-section" className="space-y-8 pb-28 scroll-mt-24">
        {/* Search & Dietary Filters Bar */}
        <div className="bg-themeCardBg border border-themeText/15 rounded-2xl p-4 shadow-sm space-y-3 text-start">
          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center">
            <div className="relative flex-1">
              <label htmlFor="menu-search-input" className="sr-only">
                {isHe ? 'חיפוש מנות בתפריט' : 'Search catering dishes'}
              </label>
              <Search
                size={16}
                aria-hidden="true"
                className="absolute start-3 top-1/2 -translate-y-1/2 text-themeText/50 pointer-events-none"
              />
              <input
                id="menu-search-input"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  isHe
                    ? 'חיפוש מנה, מרכיב או קטגוריה (למשל: סלמון, קיש, פיקניק)...'
                    : 'Search dishes or ingredients (e.g. salmon, quiche, platter)...'
                }
                className="w-full bg-themeBg border border-themeText/20 rounded-xl ps-9 pe-9 py-2.5 text-sm text-themeText outline-none focus:border-themePrimary"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label={isHe ? 'נקה חיפוש' : 'Clear search'}
                  className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1 text-themeText/60 hover:text-themeText"
                >
                  <X size={15} />
                </button>
              )}
            </div>

            {(searchQuery || selectedDietary.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedDietary([]);
                }}
                className="px-3 py-2 text-xs font-bold rounded-xl border border-themeText/20 hover:bg-themeBg text-themeText shrink-0"
              >
                {isHe ? 'איפוס סינון' : 'Reset Filters'}
              </button>
            )}
          </div>

          {/* Dietary & Allergen Filter Pills */}
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-bold text-themeText/75 flex items-center gap-1 me-1">
              <Filter size={13} className="text-themePrimary" aria-hidden="true" />
              <span>{isHe ? 'סינון תזונתי:' : 'Dietary Filters:'}</span>
            </span>
            {availableFilterTags.slice(0, 6).map((opt) => {
              const active = selectedDietary.includes(opt.id);
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleDietaryFilter(opt.id)}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${active
                    ? 'bg-themeHeaderBg text-themeHeaderTxt border-themeHeaderBg'
                    : 'bg-themeBg text-themeText/85 border-themeText/15 hover:border-themePrimary'
                    }`}
                >
                  {isHe ? opt.labelHe : opt.labelEn}
                </button>
              );
            })}
          </div>

          <p className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 flex items-start gap-2">
            <ShieldAlert size={14} className="shrink-0 mt-0.5 text-amber-800" aria-hidden="true" />
            <span>{isHe ? DIETARY_DISCLAIMER.he : DIETARY_DISCLAIMER.en}</span>
          </p>
        </div>

        {/* Empty filter result state */}
        {filteredItems.length === 0 ? (
          <div className="bg-themeCardBg rounded-2xl border border-themeText/15 p-10 text-center space-y-3">
            <p className="text-base font-bold text-themeText">
              {isHe
                ? 'לא נמצאו מנות התואמות לחיפוש או לסינון שנבחר.'
                : 'No dishes match your search or dietary filters.'}
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedDietary([]);
              }}
              className="px-4 py-2 rounded-xl bg-themeHeaderBg text-themeHeaderTxt text-xs font-bold"
            >
              {isHe ? 'הציגו את כל המנות' : 'Show All Dishes'}
            </button>
          </div>
        ) : (
          CATEGORY_ORDER.map((cat) => {
            const catItems = groupedItems[cat];
            if (!catItems || catItems.length === 0) return null;

            const sectionId = `cat-${cat.replace(/\s+/g, '-')}`;

            return (
              <section key={cat} id={sectionId} className="scroll-mt-44 md:scroll-mt-48">
                <div className="flex items-center gap-4 mb-4 px-2">
                  <h3 className="text-xl md:text-3xl font-serif font-bold text-themeText relative">
                    {(t.categories as Record<string, string>)[cat] || cat}
                    <span className="block w-10 md:w-14 h-1 bg-themePrimary rounded-full mt-1.5" />
                  </h3>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 md:gap-5">
                  {catItems.map((item) => {
                    const suggestedQty =
                      totalGuests > 0
                        ? getSuggestedQuantity(
                          item,
                          adultCount,
                          childCount,
                          calculationSettings,
                          cart
                        )
                        : 1;
                    const localItem = getLocalizedItem(item, language);
                    const fallbackDir =
                      !isHe && hasHebrewChars(localItem.name) ? 'rtl' : undefined;
                    const showUnitBadge = !isNonFoodExtra(item) && item.is_tray && item.units_per_tray;

                    return (
                      <article
                        key={item.id}
                        id={`item-${item.id}`}
                        className="group relative bg-themeCardBg rounded-xl overflow-hidden shadow-sm border border-themeText/10 hover:shadow-lg hover:border-themePrimary/50 transition-all duration-300 flex flex-col justify-between"
                      >
                        <button
                          type="button"
                          onClick={() => openAddModal(item)}
                          aria-label={
                            isHe
                              ? `צפייה בפרטים והוספת ${localItem.name}`
                              : `View details and customize ${localItem.name}`
                          }
                          className="relative aspect-[4/3] w-full bg-themeBg/40 overflow-hidden text-start focus-visible:outline focus-visible:outline-2 focus-visible:outline-themePrimary"
                        >
                          {renderDishMedia(item, localItem.name)}
                          {item.is_premium && (
                            <div className="absolute top-0 right-0 bg-themeHeaderBg text-themeHeaderTxt text-[10px] md:text-xs px-2 py-1 rounded-bl-lg font-bold tracking-wider z-10 flex items-center gap-1 shadow-md border-b border-l border-themePrimary/40">
                              <Star size={10} fill="currentColor" className="text-themePrimary" />
                              <span>{t.premium}</span>
                            </div>
                          )}
                        </button>

                        <div className="p-3 md:p-4 flex flex-col flex-1 text-start">
                          <h4
                            dir={fallbackDir}
                            className="text-sm md:text-base font-bold text-themeText leading-snug line-clamp-2 min-h-[2.4em] mb-1"
                          >
                            {localItem.name}
                          </h4>

                          {appConfig.ecommerce_mode ? (
                            <div className="flex items-baseline flex-wrap gap-1 mb-1">
                              <span className="text-base md:text-lg font-bold text-themeText">
                                ₪{item.price}
                              </span>
                              <span className="text-[11px] text-themeText/70">
                                / {getUnitName(item.unit_type)}
                              </span>
                              {showUnitBadge && (
                                <span className="text-[11px] text-themeText/80 font-bold">
                                  ({item.units_per_tray} {isHe ? "יח'" : 'pcs'})
                                </span>
                              )}
                            </div>
                          ) : (
                            showUnitBadge && (
                              <div className="mb-1">
                                <span className="text-[11px] text-themeText/85 font-bold font-sans">
                                  ({item.units_per_tray}{' '}
                                  {isHe ? 'יחידות במגש' : 'units per tray'})
                                </span>
                              </div>
                            )
                          )}

                          <div className="text-[11px] md:text-xs text-themeText/75 mb-2 flex items-center gap-1.5">
                            <Info
                              size={12}
                              className="text-themePrimary shrink-0"
                              aria-hidden="true"
                            />
                            <span>{formatServingLabel(item)}</span>
                          </div>

                          {item.dietary_tags && item.dietary_tags.length > 0 && (
                            <div className="flex flex-wrap gap-1 mb-2">
                              {item.dietary_tags.slice(0, 2).map((tag) => {
                                const meta = DIETARY_TAG_OPTIONS.find((o) => o.id === tag);
                                return (
                                  <span
                                    key={tag}
                                    className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-themeBg border border-themeText/15 text-themeText/80"
                                  >
                                    {meta ? (isHe ? meta.labelHe : meta.labelEn) : tag}
                                  </span>
                                );
                              })}
                            </div>
                          )}

                          <p
                            dir={!isHe && hasHebrewChars(localItem.description) ? 'rtl' : undefined}
                            className="hidden md:block text-themeText/75 text-xs mb-3 leading-relaxed line-clamp-2"
                          >
                            {localItem.description}
                          </p>

                          <div className="mt-auto pt-1">
                            <button
                              type="button"
                              onClick={() => openAddModal(item)}
                              disabled={!item.availability_status}
                              className={`w-full py-2 md:py-2.5 px-2 rounded-lg flex items-center justify-center gap-1.5 font-bold text-xs md:text-sm transition-colors ${!item.availability_status
                                ? 'bg-themeText/10 text-themeText/60 cursor-not-allowed'
                                : 'bg-themeHeaderBg text-themeHeaderTxt shadow-sm hover:opacity-95 active:scale-[0.99]'
                                }`}
                            >
                              {!item.availability_status ? (
                                t.outOfStock
                              ) : (
                                <>
                                  <Plus size={14} className="md:w-4 md:h-4 shrink-0" />
                                  <span>
                                    {totalGuests > 0
                                      ? `${t.add} (${suggestedQty})`
                                      : t.addToCart}
                                  </span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })
        )}
      </div>

      {/* Dish Detail & Customization Accessible Modal */}
      <AccessibleModal
        isOpen={Boolean(itemToAdd)}
        onClose={closeDishModal}
        titleId="dish-modal-title"
        initialFocus="title"
        showCloseButton={false}
        ariaLabel={itemToAdd ? getLocalizedItem(itemToAdd, language).name : 'Dish details'}
        closeLabel={isHe ? 'סגור חלון מנה' : 'Close dish details'}
        dir={isHe ? 'rtl' : 'ltr'}
        overlayClassName="bg-black/70 backdrop-blur-sm p-2 sm:p-4"
        contentClassName={
          enablePeek
            ? 'bg-transparent text-themeText w-full md:max-w-2xl max-h-[min(88dvh,calc(var(--modal-vvh,100dvh)*0.88))] flex flex-col overflow-hidden relative'
            : 'bg-themeBg text-themeText w-full md:max-w-lg max-h-[min(88dvh,calc(var(--modal-vvh,100dvh)*0.88))] rounded-2xl md:rounded-3xl flex flex-col shadow-2xl overflow-hidden border border-themeText/15 relative'
        }
      >
        {itemToAdd && (() => {
          const leftSlotItem = isHe ? nextItem : prevItem;
          const rightSlotItem = isHe ? prevItem : nextItem;
          const activePositionLabel =
            navItems.length > 1 && currentIndex >= 0
              ? `${currentIndex + 1} / ${navItems.length}`
              : undefined;
          const getNeighborPositionLabel = (neighbor: MenuItem | null): string | undefined => {
            if (!neighbor || navItems.length <= 1 || currentIndex < 0) return undefined;
            if (neighbor.id === prevItem?.id) return `${currentIndex} / ${navItems.length}`;
            if (neighbor.id === nextItem?.id) return `${currentIndex + 2} / ${navItems.length}`;
            return undefined;
          };

          const slotClassName = enablePeek
            ? 'w-[80%] shrink-0 flex flex-col min-h-0'
            : 'w-full shrink-0 flex flex-col min-h-0';

          const renderSlot = (slotItem: MenuItem | null, slotKey: string) => {
            if (!slotItem) {
              return (
                <div
                  key={slotKey}
                  aria-hidden="true"
                  ref={(el) => {
                    if (el) el.setAttribute('inert', '');
                  }}
                  className={enablePeek ? 'w-[80%] shrink-0' : 'w-full shrink-0'}
                />
              );
            }

            return (
              <div key={slotKey} className={slotClassName}>
                <DishModalPage
                  item={slotItem}
                  language={language}
                  isHe={isHe}
                  ecommerceMode={Boolean(appConfig.ecommerce_mode)}
                  quantity={getDefaultQuantityForItem(slotItem)}
                  notes=""
                  selectedMods={[]}
                  isPreview
                  isPeekLayout={enablePeek}
                  hasValidImage={
                    isValidHttpMediaUrl(slotItem.image_url) && !failedImages[slotItem.id]
                  }
                  renderMedia={(dish, localName) => renderDishMedia(dish, localName, true)}
                  formatServingLabel={formatServingLabel}
                  getUnitName={getUnitName}
                  t={t}
                  positionLabel={getNeighborPositionLabel(slotItem)}
                  categoryLabel={getCategoryLabel(slotItem.category)}
                />
              </div>
            );
          };

          return (
            <>
              <div className="sr-only" aria-live="polite" aria-atomic="true">
                {liveAnnouncement}
              </div>

              {isSwipeDebug && debugSwipeInfo && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-3 start-3 z-30 bg-black/80 text-emerald-300 font-mono text-[10px] px-2 py-1 rounded"
                >
                  {`${debugSwipeInfo.event} | axis:${debugSwipeInfo.axis} | dx:${Math.round(debugSwipeInfo.dx)} dy:${Math.round(debugSwipeInfo.dy)}`}
                </div>
              )}

              {navItems.length > 1 && !isZoomed && (
                <>
                  <button
                    type="button"
                    data-no-swipe="true"
                    onClick={() => triggerSlide('prev')}
                    disabled={!hasPrev || isAnimating}
                    aria-label={isHe ? 'המנה הקודמת' : 'Previous dish'}
                    className={`hidden [@media(hover:hover)_and_(pointer:fine)]:flex items-center justify-center absolute top-20 md:top-[6.5rem] -translate-y-1/2 start-1.5 z-30 w-11 h-11 rounded-full bg-black/55 text-white border border-white/20 shadow-md backdrop-blur-sm transition-opacity focus-visible:outline focus-visible:outline-2 focus-visible:outline-themePrimary ${
                      hasPrev
                        ? 'hover:bg-black/75 opacity-100'
                        : 'opacity-30 pointer-events-none'
                    }`}
                  >
                    {isHe ? (
                      <ChevronRight size={22} aria-hidden="true" />
                    ) : (
                      <ChevronLeft size={22} aria-hidden="true" />
                    )}
                  </button>

                  <button
                    type="button"
                    data-no-swipe="true"
                    onClick={() => triggerSlide('next')}
                    disabled={!hasNext || isAnimating}
                    aria-label={isHe ? 'המנה הבאה' : 'Next dish'}
                    className={`hidden [@media(hover:hover)_and_(pointer:fine)]:flex items-center justify-center absolute top-20 md:top-[6.5rem] -translate-y-1/2 end-1.5 z-30 w-11 h-11 rounded-full bg-black/55 text-white border border-white/20 shadow-md backdrop-blur-sm transition-opacity focus-visible:outline focus-visible:outline-2 focus-visible:outline-themePrimary ${
                      hasNext
                        ? 'hover:bg-black/75 opacity-100'
                        : 'opacity-30 pointer-events-none'
                    }`}
                  >
                    {isHe ? (
                      <ChevronLeft size={22} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={22} aria-hidden="true" />
                    )}
                  </button>
                </>
              )}

              <div
                ref={viewportRef}
                data-pager-viewport=""
                className="relative flex flex-col flex-auto min-h-0 w-full overflow-hidden"
                style={{ touchAction: 'pan-y', overscrollBehaviorX: 'none' }}
                {...pointerHandlers}
              >
                <div
                  ref={trackRef}
                  dir="ltr"
                  className="flex flex-row flex-auto min-h-0 w-full"
                  style={{
                    transform: getRestTransformCss(pageWidthRatio, gapPx),
                    gap: gapPx ? `${gapPx}px` : undefined,
                  }}
                >
                  {renderSlot(leftSlotItem, `left-${leftSlotItem?.id ?? 'empty'}`)}

                  <div className={slotClassName}>
                    <DishModalPage
                      item={itemToAdd}
                      language={language}
                      isHe={isHe}
                      ecommerceMode={Boolean(appConfig.ecommerce_mode)}
                      quantity={addQuantity}
                      notes={notes}
                      selectedMods={selectedMods}
                      isPeekLayout={enablePeek}
                      hasValidImage={
                        isValidHttpMediaUrl(itemToAdd.image_url) && !failedImages[itemToAdd.id]
                      }
                      renderMedia={(dish, localName) => renderDishMedia(dish, localName, true)}
                      formatServingLabel={formatServingLabel}
                      getUnitName={getUnitName}
                      t={t}
                      positionLabel={activePositionLabel}
                      categoryLabel={getCategoryLabel(itemToAdd.category)}
                      scrollContainerRef={activeScrollRef}
                      titleRef={activeTitleRef}
                      onClose={closeDishModal}
                      closeLabel={isHe ? 'סגור חלון מנה' : 'Close dish details'}
                      onZoom={() => setIsZoomed(true)}
                      onQuantityChange={setAddQuantity}
                      onToggleMod={toggleMod}
                      onNotesChange={setNotes}
                      onConfirm={handleConfirmAdd}
                    />
                  </div>

                  {renderSlot(rightSlotItem, `right-${rightSlotItem?.id ?? 'empty'}`)}
                </div>
              </div>
            </>
          );
        })()}
      </AccessibleModal>

      {/* Portaled Zoom Lightbox */}
      <AccessibleModal
        isOpen={Boolean(itemToAdd && isZoomed && isValidHttpMediaUrl(itemToAdd.image_url))}
        onClose={() => setIsZoomed(false)}
        ariaLabel={itemToAdd ? getLocalizedItem(itemToAdd, language).name : 'Zoomed photo'}
        closeLabel={isHe ? 'סגור תמונה מוגדלת' : 'Close zoomed photo'}
        dir={isHe ? 'rtl' : 'ltr'}
        overlayClassName="z-[1010] bg-stone-950/95 p-3 md:p-8"
        contentClassName="relative max-w-4xl w-full max-h-[90vh] flex items-center justify-center outline-none"
      >
        {itemToAdd && itemToAdd.image_url && (
          <img
            src={toCloudinaryOptimizedImageUrl(itemToAdd.image_url, 1280)}
            alt={getLocalizedItem(itemToAdd, language).name}
            className="max-w-full max-h-[85vh] object-contain rounded-xl shadow-2xl"
          />
        )}
      </AccessibleModal>
    </>
  );
};
