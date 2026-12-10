// Presentational dish modal body shared by both the active dish page and inert neighbor previews.

import React, { useEffect, useRef } from 'react';
import { Check, Info, Maximize2, Minus, Plus, X } from 'lucide-react';
import { MenuItem } from '../types';
import { getLocalizedItem, Translations } from '../store';

export const hasHebrewChars = (text?: string): boolean =>
  Boolean(text && /[\u0590-\u05FF]/.test(text));

export const isNonFoodExtra = (item: MenuItem): boolean =>
  item.category === 'Extras' &&
  /כפות|סכו|מפית|צלחת חד|מזלג|סכין|מגש הגשה|spoon|utensil|napkin|cutlery/i.test(
    `${item.name} ${item.name_en || ''}`
  );

export interface DishModalPageProps {
  item: MenuItem;
  language: 'he' | 'en';
  isHe: boolean;
  ecommerceMode: boolean;
  quantity: number;
  notes: string;
  selectedMods: string[];
  isPreview?: boolean;
  hasValidImage: boolean;
  renderMedia: (item: MenuItem, localizedName: string) => React.ReactNode;
  formatServingLabel: (item: MenuItem) => string;
  getUnitName: (type: string) => string;
  t: Translations;
  positionLabel?: string;
  categoryLabel?: string;
  isPeekLayout?: boolean;
  scrollContainerRef?: React.RefObject<HTMLDivElement>;
  titleRef?: React.RefObject<HTMLHeadingElement>;
  onClose?: () => void;
  closeLabel?: string;
  onZoom?: () => void;
  onQuantityChange?: (nextQuantity: number) => void;
  onToggleMod?: (mod: string) => void;
  onNotesChange?: (nextNotes: string) => void;
  onConfirm?: () => void;
}

export const DishModalPage: React.FC<DishModalPageProps> = ({
  item,
  language,
  isHe,
  ecommerceMode,
  quantity,
  notes,
  selectedMods,
  isPreview = false,
  hasValidImage,
  renderMedia,
  formatServingLabel,
  getUnitName,
  t,
  positionLabel,
  categoryLabel,
  isPeekLayout = false,
  scrollContainerRef,
  titleRef,
  onClose,
  closeLabel,
  onZoom,
  onQuantityChange,
  onToggleMod,
  onNotesChange,
  onConfirm,
}) => {
  const localItem = getLocalizedItem(item, language);
  const notesScrollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (notesScrollTimerRef.current !== null) {
        window.clearTimeout(notesScrollTimerRef.current);
        notesScrollTimerRef.current = null;
      }
    };
  }, []);

  const handleNotesFocus = (e: React.FocusEvent<HTMLTextAreaElement>) => {
    if (isPreview) return;
    const el = e.currentTarget;
    if (notesScrollTimerRef.current !== null) {
      window.clearTimeout(notesScrollTimerRef.current);
    }
    notesScrollTimerRef.current = window.setTimeout(() => {
      notesScrollTimerRef.current = null;
      if (el.isConnected) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }, 250);
  };

  return (
    <div
      dir={isHe ? 'rtl' : 'ltr'}
      aria-hidden={isPreview ? 'true' : undefined}
      ref={
        isPreview
          ? (el) => {
              if (el) el.setAttribute('inert', '');
            }
          : undefined
      }
      className={`flex flex-col flex-auto min-h-0 w-full ${
        isPeekLayout
          ? 'rounded-2xl md:rounded-3xl bg-themeBg border border-themeText/15 shadow-2xl overflow-hidden'
          : ''
      } ${isPreview ? 'select-none pointer-events-none' : ''} ${
        isPreview && isPeekLayout ? 'opacity-85' : ''
      }`}
    >
      {/* Hero image header */}
      <div className="relative h-40 md:h-52 bg-themeBg shrink-0 group">
        {renderMedia(item, localItem.name)}
        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/25 to-transparent pointer-events-none" />

        {!isPreview && onClose && (
          <button
            type="button"
            data-no-swipe="true"
            onClick={onClose}
            aria-label={closeLabel || (isHe ? 'סגור' : 'Close')}
            className="absolute top-3 end-3 z-20 p-2 rounded-full bg-themeCardBg/90 text-themeText hover:bg-themeText/10 border border-themeText/15 shadow-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-themePrimary"
          >
            <X size={20} />
          </button>
        )}

        {!isPreview && hasValidImage && onZoom && (
          <button
            type="button"
            data-no-swipe="true"
            onClick={onZoom}
            aria-label={isHe ? 'הגדלת תמונה' : 'Zoom image'}
            className="absolute bottom-3 end-3 text-white bg-black/60 hover:bg-black/80 p-2 rounded-full z-20 transition-colors"
          >
            <Maximize2 size={16} />
          </button>
        )}

        <div className="absolute bottom-0 inset-x-0 p-4 z-10 pointer-events-none text-start">
          <div className="pe-10 min-w-0">
            {positionLabel && (
              <span className="inline-block mb-1 px-2 py-0.5 rounded-full bg-black/55 text-white/90 text-[11px] font-bold tracking-wide backdrop-blur-sm">
                {positionLabel}
              </span>
            )}
            <h3
              id={isPreview ? undefined : 'dish-modal-title'}
              ref={isPreview ? undefined : titleRef}
              tabIndex={isPreview ? undefined : -1}
              dir={!isHe && hasHebrewChars(localItem.name) ? 'rtl' : undefined}
              className="text-lg md:text-2xl font-serif font-bold text-white leading-tight drop-shadow outline-none"
            >
              {localItem.name}
            </h3>
            {categoryLabel && (
              <span
                dir={!isHe && hasHebrewChars(categoryLabel) ? 'rtl' : undefined}
                className="block mt-0.5 text-[11px] md:text-xs font-medium text-white/80 drop-shadow"
              >
                {categoryLabel}
              </span>
            )}
            {ecommerceMode && (
              <div className="flex items-center gap-2 mt-1">
                <span className="text-sm font-bold text-amber-300">₪{item.price}</span>
                <span className="text-stone-200 text-xs">/ {getUnitName(item.unit_type)}</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Scrollable customization body */}
      <div
        ref={isPreview ? undefined : scrollContainerRef}
        style={{ overscrollBehaviorX: 'none' }}
        className="flex-auto min-h-0 overflow-y-auto p-4 space-y-4 text-start"
      >
        <div className="bg-themeCardBg p-3.5 rounded-xl border border-themeText/10 shadow-sm">
          <p
            dir={!isHe && hasHebrewChars(localItem.description) ? 'rtl' : undefined}
            className="text-themeText/85 text-xs md:text-sm leading-relaxed"
          >
            {localItem.description || t.description}
          </p>
        </div>

        <div className="flex items-center justify-between bg-themeCardBg p-3 rounded-xl border border-themeText/10 text-xs md:text-sm">
          <span className="font-bold flex items-center gap-1.5">
            <Info size={16} className="text-themePrimary" />
            <span>{isHe ? 'כמות וסועדים' : 'Servings / Capacity'}</span>
          </span>
          <span className="font-semibold">
            {formatServingLabel(item)}
            {!isNonFoodExtra(item) &&
              item.is_tray &&
              item.units_per_tray &&
              ` (${item.units_per_tray} ${isHe ? 'יחידות במגש' : 'units per tray'})`}
          </span>
        </div>

        <div className="flex items-center justify-between bg-themeCardBg p-3 rounded-xl border border-themeText/10">
          <span className="font-bold text-sm">{t.customizeTitle}</span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              tabIndex={isPreview ? -1 : undefined}
              disabled={isPreview}
              aria-label={isHe ? 'הפחת כמות' : 'Decrease quantity'}
              onClick={
                isPreview ? undefined : () => onQuantityChange?.(Math.max(1, quantity - 1))
              }
              className="w-8 h-8 rounded-full bg-themeBg border border-themeText/20 grid place-items-center text-themeText"
            >
              <Minus size={14} />
            </button>
            <span className="text-base font-bold w-6 text-center">{quantity}</span>
            <button
              type="button"
              tabIndex={isPreview ? -1 : undefined}
              disabled={isPreview}
              aria-label={isHe ? 'הגדל כמות' : 'Increase quantity'}
              onClick={
                isPreview ? undefined : () => onQuantityChange?.(Math.min(500, quantity + 1))
              }
              className="w-8 h-8 rounded-full bg-themeHeaderBg text-themeHeaderTxt grid place-items-center shadow-sm"
            >
              <Plus size={14} />
            </button>
          </div>
        </div>

        {localItem.modifications.length > 0 && (
          <div className="space-y-2">
            <span className="block text-xs font-bold text-themeText/75 px-1">
              {t.modifications}
            </span>
            <div className="flex flex-wrap gap-2">
              {localItem.modifications.map((mod) => {
                const selected = selectedMods.includes(mod);
                return (
                  <button
                    key={mod}
                    type="button"
                    tabIndex={isPreview ? -1 : undefined}
                    disabled={isPreview}
                    aria-pressed={selected}
                    onClick={isPreview ? undefined : () => onToggleMod?.(mod)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors flex items-center gap-1.5 ${
                      selected
                        ? 'bg-themeHeaderBg text-themeHeaderTxt border-themeHeaderBg'
                        : 'bg-themeCardBg text-themeText/80 border-themeText/15'
                    }`}
                  >
                    {selected && <Check size={12} />}
                    <span>{mod}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="space-y-1.5">
          <label
            htmlFor={isPreview ? undefined : 'dish-item-notes'}
            className="block text-xs font-bold text-themeText/80 px-1"
          >
            {t.notesPlaceholder}
          </label>
          <textarea
            id={isPreview ? undefined : 'dish-item-notes'}
            tabIndex={isPreview ? -1 : undefined}
            readOnly={isPreview}
            value={notes}
            onFocus={isPreview ? undefined : handleNotesFocus}
            onChange={isPreview ? undefined : (e) => onNotesChange?.(e.target.value)}
            maxLength={300}
            placeholder={
              isHe
                ? 'דגשים מיוחדים, אלרגיות (יאושר ישירות מול איילה)...'
                : 'Special requests, allergies (confirmed directly with Ayala)...'
            }
            className="w-full p-3 bg-themeCardBg border border-themeText/20 rounded-xl focus:outline-none focus:border-themePrimary min-h-[76px] text-xs resize-none text-themeText"
          />
        </div>
      </div>

      {/* Sticky footer with total and confirm button */}
      <div className="bg-themeCardBg border-t border-themeText/15 p-4 flex gap-3 shrink-0">
        {ecommerceMode && (
          <div className="flex flex-col justify-center">
            <div className="text-[11px] text-themeText/70 font-bold">{t.total}</div>
            <div className="text-xl font-bold font-serif text-themeText leading-none">
              ₪{item.price * quantity}
            </div>
          </div>
        )}
        <button
          type="button"
          tabIndex={isPreview ? -1 : undefined}
          disabled={isPreview}
          onClick={isPreview ? undefined : onConfirm}
          className="flex-1 bg-themeHeaderBg text-themeHeaderTxt font-bold py-3 rounded-xl hover:opacity-95 transition shadow-md flex items-center justify-center text-base"
        >
          {t.confirmAdd}
        </button>
      </div>
    </div>
  );
};
