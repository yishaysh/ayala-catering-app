
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
    MenuItem,
    Category,
    UnitType,
    EventType,
    Coupon,
    GalleryItem,
    Order,
    Review,
    PracticalInfoConfig,
    EventPackage,
    CartItem,
    ThemeConfig,
} from '../types';
import { useStore, translations, getLocalizedItem, type Translations } from '../store';
import { Pencil, Save, X, LogOut, Plus, Minus, Calculator, Settings, ChevronDown, ChevronUp, ToggleRight, ToggleLeft, Upload, Image as ImageIcon, Loader2, Tag, Trash2, Users, Truck, Palette, Award, ShoppingBag, Calendar, MessageSquare, Check, CheckCheck, FileText, AlertTriangle, Copy, RefreshCw, BarChart3, Clock, Package, Bell, BellOff, Smartphone, Send } from 'lucide-react';
import { api, type PushDeviceInfo } from '../lib/api';
import {
    canPromptPwaInstall,
    getCurrentBrowserSubscription,
    getPushPermissionState,
    inferDefaultDeviceLabel,
    isIosDevice,
    isPwaInstalled,
    isStandaloneMode,
    isWebPushSupported,
    subscribeCurrentDevice,
    subscribePwaInstallChange,
    triggerPwaInstall,
    unsubscribeCurrentDevice,
    type PushPermissionState,
} from '../lib/push';
import { auditMenuCatalog, evaluateKosherStatus, type KosherStatusEvaluation } from '../../shared/media';
import { DEFAULT_CONTACT_CONFIG, DIETARY_TAG_OPTIONS } from '../../shared/config';
import { useBackButton } from '../hooks/useBackButton';
import { AccessibleModal } from './AccessibleModal';
import { FeedbackModal, FeedbackType } from './FeedbackModal';
import { ConfirmationModal } from './ConfirmationModal';
import { sanitizeHexColor } from './ThemeStyles';

const formatKosherStatusLabel = (evalRes: KosherStatusEvaluation, lang: 'he' | 'en'): string => {
    if (evalRes.status === 'expired') {
        return lang === 'he' ? `תוקף התעודה פג (${evalRes.metadata.validUntil})` : `Certificate expired (${evalRes.metadata.validUntil})`;
    }
    if (evalRes.status === 'expiring_soon') {
        return lang === 'he' ? `בתוקף (פג בעוד ${evalRes.daysRemaining ?? 0} ימים)` : `Expiring soon (${evalRes.daysRemaining ?? 0} days left)`;
    }
    if (evalRes.status === 'valid') {
        return lang === 'he' ? `בתוקף עד ${evalRes.metadata.validUntil}` : `Valid until ${evalRes.metadata.validUntil}`;
    }
    return lang === 'he' ? 'לא מאומת / חסר תאריך תוקף' : 'Unverified / expiry date missing';
};

const escapeHtml = (value: unknown): string =>
    String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

const getErrorMessage = (err: unknown, fallback: string): string =>
    err instanceof Error && err.message ? err.message : fallback;

interface AdminDashboardProps {
    onExit: () => void;
    initialTab?: number;
    targetOrderId?: string;
}

const CATEGORY_OPTIONS: Category[] = [
    'Salads',
    'Cold Platters',
    'Sandwiches',
    'Dips',
    'Main Courses',
    'Pastries',
    'Desserts',
    'Picnic Baskets',
    'Extras'
];

const UNIT_OPTIONS: UnitType[] = ['tray', 'unit', 'liter', 'weight'];
const EVENT_TYPES: EventType[] = ['basic', 'premium', 'plus'];

export const AdminDashboard: React.FC<AdminDashboardProps> = ({ onExit, initialTab = 0, targetOrderId }) => {
    const {
        menuItems, hydrateAdminMenu, updateMenuItem, addMenuItem, deleteMenuItem,
        calculationSettings, updateCalculationSettings,
        advancedSettings, updateAdvancedSettings,
        featureFlags, updateFeatureFlags,
        language, getCoupons, createCoupon, deleteCoupon,
        appConfig, updateAppConfig, getDeliveryFee,
        theme, updateTheme, gallery, updateGallery,
        kosherCertUrl, kosherMetadata, kosherEvaluation, updateKosherMetadata,
        publicContact, packages, updatePracticalInfo, updatePackages,
        moderateReview, deleteReview,
        aboutUs, updateAboutUs
    } = useStore();

    const [adminReviews, setAdminReviews] = useState<Review[]>([]);
    const [telemetrySummary, setTelemetrySummary] = useState<Array<{ event_name: string; count: number }>>([]);
    const [kosherDraftIssuer, setKosherDraftIssuer] = useState('');
    const [kosherDraftValidUntil, setKosherDraftValidUntil] = useState('');
    const [practicalDraft, setPracticalDraft] = useState<PracticalInfoConfig>({
        phoneDisplay: DEFAULT_CONTACT_CONFIG.phoneDisplay,
        whatsappDigits: DEFAULT_CONTACT_CONFIG.whatsappDigits,
        notificationEmail: '',
        contactEmail: '',
        pickupAreaHe: DEFAULT_CONTACT_CONFIG.pickupAreaHe,
        pickupAreaEn: DEFAULT_CONTACT_CONFIG.pickupAreaEn,
        pickupPublicNoteHe: DEFAULT_CONTACT_CONFIG.pickupPublicNoteHe,
        pickupPublicNoteEn: DEFAULT_CONTACT_CONFIG.pickupPublicNoteEn,
        serviceAreaHe: DEFAULT_CONTACT_CONFIG.serviceAreaHe,
        serviceAreaEn: DEFAULT_CONTACT_CONFIG.serviceAreaEn,
        blockedDates: [],
        maxDeliveryDistanceKm: null,
        businessHoursHe: '',
        businessHoursEn: '',
    });
    const [blockedDatesInput, setBlockedDatesInput] = useState('');
    const [packagesDraft, setPackagesDraft] = useState<EventPackage[]>([]);

    // Web Push notification management state
    const [pushLoading, setPushLoading] = useState(false);
    const [pushBusy, setPushBusy] = useState(false);
    const [pushTesting, setPushTesting] = useState(false);
    const [pushRemovingId, setPushRemovingId] = useState<string | null>(null);
    const [pushConfigured, setPushConfigured] = useState<boolean>(false);
    const [pushVapidKey, setPushVapidKey] = useState<string | null>(null);
    const [pushDevices, setPushDevices] = useState<PushDeviceInfo[]>([]);
    const [currentPushEndpoint, setCurrentPushEndpoint] = useState<string | null>(null);
    const [pushPermission, setPushPermission] = useState<PushPermissionState>(() => getPushPermissionState());
    const [pushDeviceLabel, setPushDeviceLabel] = useState<string>(() => inferDefaultDeviceLabel());
    const [pushNotice, setPushNotice] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

    // PWA install prompt state (shown only in Admin mode when not yet installed)
    const [canInstallPwa, setCanInstallPwa] = useState<boolean>(() => canPromptPwaInstall());
    const [isInstalledPwa, setIsInstalledPwa] = useState<boolean>(() => isPwaInstalled());
    const [installBannerDismissed, setInstallBannerDismissed] = useState<boolean>(false);
    const [installingPwa, setInstallingPwa] = useState<boolean>(false);

    useEffect(() => {
        const syncInstallState = () => {
            setCanInstallPwa(canPromptPwaInstall());
            setIsInstalledPwa(isPwaInstalled());
        };
        syncInstallState();
        return subscribePwaInstallChange(syncInstallState);
    }, []);

    const handleInstallPwa = async () => {
        setInstallingPwa(true);
        try {
            const outcome = await triggerPwaInstall();
            if (outcome === 'accepted') {
                setIsInstalledPwa(true);
                setCanInstallPwa(false);
            }
        } finally {
            setInstallingPwa(false);
        }
    };

    const loadPushStatus = useCallback(async () => {
        setPushLoading(true);
        try {
            const [serverRes, browserSub] = await Promise.all([
                api.fetchAdminPushStatus(),
                getCurrentBrowserSubscription(),
            ]);
            setPushConfigured(Boolean(serverRes.configured));
            setPushVapidKey(serverRes.vapidPublicKey || null);
            setPushDevices(Array.isArray(serverRes.devices) ? serverRes.devices : []);
            setCurrentPushEndpoint(browserSub?.endpoint || null);
            setPushPermission(getPushPermissionState());
        } catch (err) {
            console.error('Error loading push notification status:', err);
        } finally {
            setPushLoading(false);
        }
    }, []);

    const isIosOutsidePwa = isIosDevice() && !isStandaloneMode();
    const webPushSupported = isWebPushSupported();
    const isCurrentDeviceRegistered = Boolean(
        currentPushEndpoint &&
        pushDevices.some((device) => device.endpoint === currentPushEndpoint && device.active)
    );

    const pushStatusMode: 'needs_install' | 'unsupported' | 'unconfigured' | 'denied' | 'on' | 'off' = (() => {
        if (isIosOutsidePwa) return 'needs_install';
        if (!webPushSupported) return 'unsupported';
        if (!pushConfigured || !pushVapidKey) return 'unconfigured';
        if (pushPermission === 'denied') return 'denied';
        if (isCurrentDeviceRegistered) return 'on';
        return 'off';
    })();

    const handleEnablePush = async () => {
        if (!pushVapidKey) return;
        setPushBusy(true);
        setPushNotice(null);
        try {
            const { subscription } = await subscribeCurrentDevice(pushVapidKey, pushDeviceLabel);
            setCurrentPushEndpoint(subscription.endpoint);
            setPushPermission(getPushPermissionState());
            await loadPushStatus();
            setPushNotice({
                type: 'success',
                text: language === 'he'
                    ? 'התראות Push הופעלו בהצלחה במכשיר זה.'
                    : 'Push notifications enabled on this device.',
            });
        } catch (err) {
            setPushPermission(getPushPermissionState());
            setPushNotice({
                type: 'error',
                text: getErrorMessage(
                    err,
                    language === 'he' ? 'הפעלת ההתראות נכשלה.' : 'Failed enabling push notifications.'
                ),
            });
        } finally {
            setPushBusy(false);
        }
    };

    const handleDisablePush = async () => {
        setPushBusy(true);
        setPushNotice(null);
        try {
            await unsubscribeCurrentDevice();
            setCurrentPushEndpoint(null);
            await loadPushStatus();
            setPushNotice({
                type: 'info',
                text: language === 'he'
                    ? 'התראות Push כובו במכשיר זה.'
                    : 'Push notifications disabled on this device.',
            });
        } catch (err) {
            setPushNotice({
                type: 'error',
                text: getErrorMessage(
                    err,
                    language === 'he' ? 'כיבוי ההתראות נכשל.' : 'Failed disabling push notifications.'
                ),
            });
        } finally {
            setPushBusy(false);
        }
    };

    const handleSendTestPush = async () => {
        setPushTesting(true);
        setPushNotice(null);
        try {
            const res = await api.sendAdminTestPush();
            await loadPushStatus();
            if (!res.configured) {
                setPushNotice({
                    type: 'error',
                    text: language === 'he'
                        ? 'שירות התראות Push אינו מוגדר בשרת.'
                        : 'Push service is not configured on the server.',
                });
            } else if (res.sent > 0) {
                setPushNotice({
                    type: 'success',
                    text: language === 'he'
                        ? `נשלחה התראת בדיקה בהצלחה ל-${res.sent} מכשיר/ים${res.failed > 0 ? ` (${res.failed} נכשלו)` : ''}.`
                        : `Test notification sent to ${res.sent} device(s)${res.failed > 0 ? ` (${res.failed} failed)` : ''}.`,
                });
            } else {
                setPushNotice({
                    type: 'error',
                    text: language === 'he'
                        ? `לא נשלחו התראות (ניסיונות: ${res.attempted}, כישלונות: ${res.failed}).`
                        : `No notifications delivered (attempted: ${res.attempted}, failed: ${res.failed}).`,
                });
            }
        } catch (err) {
            setPushNotice({
                type: 'error',
                text: getErrorMessage(
                    err,
                    language === 'he' ? 'שליחת התראת הבדיקה נכשלה.' : 'Failed sending test push notification.'
                ),
            });
        } finally {
            setPushTesting(false);
        }
    };

    const handleRemovePushDevice = async (device: PushDeviceInfo) => {
        setPushRemovingId(device.id);
        setPushNotice(null);
        try {
            if (currentPushEndpoint && device.endpoint === currentPushEndpoint) {
                await unsubscribeCurrentDevice();
                setCurrentPushEndpoint(null);
            } else {
                await api.unsubscribeAdminPush({ id: device.id });
            }
            await loadPushStatus();
            setPushNotice({
                type: 'info',
                text: language === 'he' ? 'המכשיר הוסר מרשימת ההתראות.' : 'Device removed from push notifications.',
            });
        } catch (err) {
            setPushNotice({
                type: 'error',
                text: getErrorMessage(
                    err,
                    language === 'he' ? 'הסרת המכשיר נכשלה.' : 'Failed removing device.'
                ),
            });
        } finally {
            setPushRemovingId(null);
        }
    };

    const loadAdminReviews = useCallback(async () => {
        try {
            const res = await api.fetchAdminReviews();
            setAdminReviews(res.reviews || []);
        } catch (err) {
            console.error('Error loading admin reviews:', err);
        }
    }, []);

    const loadAdminSettings = useCallback(async () => {
        try {
            const res = await api.fetchAdminSettings();
            if (res.settings?.practical_info) {
                setPracticalDraft(res.settings.practical_info);
                setBlockedDatesInput((res.settings.practical_info.blockedDates || []).join(', '));
            }
            if (Array.isArray(res.settings?.packages)) {
                setPackagesDraft(res.settings.packages);
            }
            if (res.settings?.kosher) {
                setKosherDraftIssuer(res.settings.kosher.issuer || '');
                setKosherDraftValidUntil(res.settings.kosher.validUntil || '');
            }
        } catch (err) {
            console.error('Error loading admin settings:', err);
        }
    }, []);

    const t = translations[language]?.admin || translations['he'].admin;
    const rootT: Translations = translations[language] || translations['he'];

    const [searchTerm, setSearchTerm] = useState('');
    const [editingItem, setEditingItem] = useState<MenuItem | null>(null);
    const [isAddModalOpen, setIsAddModalOpen] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [orders, setOrders] = useState<Order[]>([]);
    const [loadingOrders, setLoadingOrders] = useState(false);
    const [expandedOrders, setExpandedOrders] = useState<Record<string, boolean>>({});
    const [orderStatusFilter, setOrderStatusFilter] = useState<string>('all');
    const toggleOrderExpanded = (orderId: string) => {
        setExpandedOrders(prev => ({
            ...prev,
            [orderId]: !prev[orderId]
        }));
    };

    // States for Quote PDF Generation Dialog
    const [quoteOrder, setQuoteOrder] = useState<Order | null>(null);
    const [quoteItems, setQuoteItems] = useState<CartItem[]>([]);
    const [quoteDiscountPercent, setQuoteDiscountPercent] = useState<number>(0);
    const [quoteWantsSetup, setQuoteWantsSetup] = useState<boolean>(false);
    const [quoteShowItemPrices, setQuoteShowItemPrices] = useState<boolean>(false);
    const [quoteDeliveryFee, setQuoteDeliveryFee] = useState<number>(0);
    const [quoteNotes, setQuoteNotes] = useState<string>('');
    const [isAddDishOpen, setIsAddDishOpen] = useState<boolean>(false);
    const [addDishSearch, setAddDishSearch] = useState<string>('');
    const [quoteSuccessData, setQuoteSuccessData] = useState<{
        isOpen: boolean;
        orderId: string;
        quoteUrl: string;
        customerName: string;
        customerPhone: string;
    } | null>(null);

    const openQuoteDialog = (order: Order) => {
        setQuoteOrder(order);
        setIsAddDishOpen(false);
        setAddDishSearch('');
        setQuoteNotes(order.notes || order.admin_notes || '');
        const items: CartItem[] = (order.items || []).map((raw) => {
            const item: CartItem = {
                ...raw,
                selected_modifications: raw.selected_modifications ? [...raw.selected_modifications] : [],
                price: Number(raw.price || 0),
                quantity: Number(raw.quantity || 1),
            };
            if (!item.price || item.price === 0) {
                // Try to find the item in menuItems to get its original price as default
                const menuI = menuItems.find(m => m.id === item.id || m.name === item.name);
                if (menuI) {
                    item.price = Number(menuI.price || 0);
                }
            }
            return item;
        });
        const calcSubtotal = items.reduce((sum: number, i) => sum + (Number(i.price || 0) * Number(i.quantity || 1)), 0);
        const calcSetup = order.wants_setup ? 1000 : 0;
        const calcDisc = Number(order.discount_amount || 0);
        const rawTotalPrice = Number(order.total_price || 0);
        const rawDeliveryFee = Number(order.delivery_fee || 0);
        const deducedDelivery = Math.max(0, rawTotalPrice - (calcSubtotal - calcDisc + calcSetup));
        const autoDelivery = order.delivery_method === 'delivery' && Number(order.distance_km || 0) > 0
            ? getDeliveryFee(Number(order.distance_km), calcSubtotal)
            : (rawDeliveryFee > 0 ? rawDeliveryFee : deducedDelivery);

        setQuoteItems(items);
        setQuoteDiscountPercent(0);
        setQuoteWantsSetup(!!order.wants_setup);
        setQuoteShowItemPrices(Boolean(order.show_item_prices));
        setQuoteDeliveryFee(autoDelivery);
    };

    const handleRemoveDishFromQuote = (index: number) => {
        setQuoteItems(prev => prev.filter((_, i) => i !== index));
    };

    const handleUpdateDishQuantity = (index: number, delta: number) => {
        setQuoteItems(prev => {
            const copy = [...prev];
            const newQty = Math.max(1, (Number(copy[index].quantity) || 1) + delta);
            copy[index] = { ...copy[index], quantity: newQty };
            return copy;
        });
    };

    const handleSetDishQuantity = (index: number, newQty: number) => {
        setQuoteItems(prev => {
            const copy = [...prev];
            copy[index] = { ...copy[index], quantity: Math.max(1, Number(newQty) || 1) };
            return copy;
        });
    };

    const handleAddDishToQuote = (dish: MenuItem) => {
        const existingIdx = quoteItems.findIndex(item => item.id === dish.id || item.name === dish.name);
        if (existingIdx >= 0) {
            handleUpdateDishQuantity(existingIdx, 1);
        } else {
            const newItem: CartItem = {
                ...dish,
                price: Number(dish.price || 0),
                quantity: 1,
                selected_modifications: [],
                notes: ''
            };
            setQuoteItems(prev => [...prev, newItem]);
        }
        setIsAddDishOpen(false);
        setAddDishSearch('');
    };

    const handleGenerateQuotePdf = async () => {
        if (!quoteOrder) return;

        const totalSubtotal = quoteItems.reduce((sum, item) => sum + (Number(item.price || 0) * Number(item.quantity || 1)), 0);
        const totalDiscount = totalSubtotal * (Number(quoteDiscountPercent || 0) / 100);
        const totalSetup = quoteWantsSetup ? 1000 : 0;
        const deliveryFeeNum = Number(quoteDeliveryFee || 0);
        const totalFinal = Math.max(0, totalSubtotal - totalDiscount + deliveryFeeNum + totalSetup);

        // Update in database via protected Admin API and mint a scoped customer token URL
        const sanitizedItems: CartItem[] = quoteItems.map((item) => ({
            ...item,
            id: item.id,
            name: item.name,
            name_en: item.name_en,
            price: Number(item.price || 0),
            quantity: Math.max(1, Number(item.quantity || 1)),
            unit_type: item.unit_type,
            is_tray: Boolean(item.is_tray),
            units_per_tray: item.units_per_tray ?? null,
            selected_modifications: Array.isArray(item.selected_modifications) ? item.selected_modifications : [],
            notes: item.notes || '',
        }));

        let savedOrder: Order | null = null;
        let mintedQuoteUrl = '';
        try {
            const res = await api.updateAdminOrder({
                id: quoteOrder.id!,
                items: sanitizedItems,
                subtotal: totalSubtotal,
                discount_amount: totalDiscount,
                delivery_fee: deliveryFeeNum,
                total_price: totalFinal,
                status: 'approved',
                wants_setup: quoteWantsSetup,
                show_item_prices: quoteShowItemPrices,
                notes: quoteNotes,
                mint_share_token: true,
            });
            savedOrder = res.order;
            mintedQuoteUrl = res.quote_url || '';
        } catch (err: unknown) {
            setFeedback({
                isOpen: true,
                type: 'error',
                title: language === 'he' ? 'שגיאה בשמירת הצעת המחיר' : 'Failed Saving Quote',
                message: getErrorMessage(err, language === 'he' ? 'לא ניתן לשמור את ההצעה כעת.' : 'Could not save quote.'),
            });
            return;
        }

        // Update local state immediately
        setOrders(prev => prev.map(o => o.id === quoteOrder.id ? (savedOrder || { ...o, status: 'approved', subtotal: totalSubtotal, discount_amount: totalDiscount, delivery_fee: deliveryFeeNum, total_price: totalFinal, wants_setup: quoteWantsSetup, show_item_prices: quoteShowItemPrices, notes: quoteNotes, items: sanitizedItems }) : o));

        // Generate and open print window (self-contained, sanitized, zero third-party script CDNs)
        const printWindow = window.open('', '_blank');
        if (printWindow) {
            const isHe = language === 'he';
            const dateStr = new Date(quoteOrder.created_at || quoteOrder.event_date).toLocaleDateString('he-IL');
            const quoteNo = escapeHtml(quoteOrder.reference_code || quoteOrder.id?.slice(0, 8).toUpperCase());
            const cleanPhone = quoteOrder.customer_phone ? quoteOrder.customer_phone.replace(/[-+\s]/g, '') : '';
            const formattedPhone = cleanPhone.startsWith('0') ? '972' + cleanPhone.slice(1) : cleanPhone;
            
            const titleText = isHe ? 'הצעת מחיר לקייטרינג חלבי' : 'Dairy Catering Quote';
            const businessName = isHe ? 'איילה – פשוט טעים' : 'Ayala – Simply Delicious';
            const safeCustomerName = escapeHtml(quoteOrder.customer_name || '');
            const safeCustomerPhone = escapeHtml(quoteOrder.customer_phone || '');
            const safeEventType = escapeHtml(quoteOrder.event_type || (isHe ? 'לא נבחר' : 'None'));
            const safeQuoteNotes = escapeHtml(quoteNotes);
            const contactEmailPart = publicContact.contactEmail
                ? (isHe ? ` • אימייל: ${escapeHtml(publicContact.contactEmail)}` : ` • Email: ${escapeHtml(publicContact.contactEmail)}`)
                : '';
            const shareMessageText = isHe
                ? `היי ${quoteOrder.customer_name}, הנה הצעת המחיר המעוצבת שהכנתי עבורך לאירוע 📄✨${mintedQuoteUrl ? `:\n${mintedQuoteUrl}` : ''}`
                : `Hi ${quoteOrder.customer_name}, here is your quote${mintedQuoteUrl ? `:\n${mintedQuoteUrl}` : ''}`;
            
            const safeTextColor = sanitizeHexColor(theme?.text_color, '#292524');
            const safeBgColor = sanitizeHexColor(theme?.bg_color, '#ffffff');
            const safePrimaryColor = sanitizeHexColor(theme?.primary_color, '#7c2d12');
            const safeCardBgColor = sanitizeHexColor(theme?.card_bg_color, '#fafaf9');

            let html = `
            <!DOCTYPE html>
            <html lang="${isHe ? 'he' : 'en'}" dir="${isHe ? 'rtl' : 'ltr'}">
            <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>${titleText} #${quoteNo}</title>
                <style>
                    @import url('https://fonts.googleapis.com/css2?family=Assistant:wght@300;400;600;700;800&family=Playfair+Display:ital,wght@0,600;0,700;1,600&display=swap');
                    
                    body {
                        font-family: 'Assistant', sans-serif;
                        color: ${safeTextColor};
                        margin: 0;
                        padding: 30px;
                        background-color: ${safeBgColor};
                        line-height: 1.5;
                        position: relative;
                    }

                    .floating-action-bar {
                        position: fixed;
                        bottom: 24px;
                        left: 50%;
                        transform: translateX(-50%);
                        z-index: 999999;
                        background: rgba(24, 24, 27, 0.94);
                        backdrop-filter: blur(16px);
                        -webkit-backdrop-filter: blur(16px);
                        padding: 10px 18px;
                        border-radius: 9999px;
                        display: flex;
                        align-items: center;
                        gap: 14px;
                        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45), 0 0 0 1.5px rgba(255, 255, 255, 0.16);
                    }

                    .floating-btn-icon {
                        width: 54px;
                        height: 54px;
                        min-width: 54px;
                        min-height: 54px;
                        border-radius: 50%;
                        display: inline-flex;
                        align-items: center;
                        justify-content: center;
                        cursor: pointer;
                        border: none;
                        text-decoration: none;
                        transition: all 0.22s cubic-bezier(0.4, 0, 0.2, 1);
                        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
                        position: relative;
                    }

                    .floating-btn-icon:hover {
                        transform: translateY(-3px) scale(1.08);
                        box-shadow: 0 10px 24px rgba(0, 0, 0, 0.4);
                    }

                    .floating-btn-icon:active {
                        transform: translateY(0) scale(0.95);
                    }

                    .btn-pdf {
                        background: linear-gradient(135deg, #ef4444 0%, #b91c1c 100%);
                        color: #ffffff;
                    }

                    .btn-whatsapp {
                        background: linear-gradient(135deg, #25D366 0%, #128C7E 100%);
                        color: #ffffff;
                    }

                    .btn-secondary {
                        background: rgba(255, 255, 255, 0.15);
                        color: #ffffff;
                        border: 1px solid rgba(255, 255, 255, 0.22);
                    }
                    .btn-secondary:hover {
                        background: rgba(255, 255, 255, 0.28);
                    }

                    .btn-icon-svg {
                        width: 26px;
                        height: 26px;
                        flex-shrink: 0;
                    }

                    /* Watermark in background */
                    .watermark {
                        position: absolute;
                        left: 50%;
                        top: 40%;
                        transform: translate(-50%, -50%);
                        width: 450px;
                        height: 450px;
                        background-image: url("/seal_stamp.png");
                        background-position: center;
                        background-repeat: no-repeat;
                        background-size: contain;
                        opacity: 0.06;
                        pointer-events: none;
                        z-index: -1;
                    }
                    
                    .header {
                        display: flex;
                        justify-content: space-between;
                        align-items: center;
                        border-bottom: 2px solid ${safePrimaryColor}20;
                        padding-bottom: 20px;
                        margin-bottom: 30px;
                    }
                    
                    .logo-container {
                        display: flex;
                        align-items: center;
                        gap: 15px;
                        text-align: right;
                    }
                    
                    body[dir="ltr"] .logo-container {
                        text-align: left;
                    }

                    .brand-logo-img {
                        width: 60px;
                        height: 60px;
                        object-fit: contain;
                    }
                    
                    .business-title {
                        font-family: 'Playfair Display', serif;
                        font-size: 28px;
                        font-weight: 700;
                        color: ${safePrimaryColor};
                        margin: 0 0 5px 0;
                    }
                    
                    .business-subtitle {
                        font-size: 13px;
                        color: ${safeTextColor}a0;
                        margin: 0;
                    }
                    
                    .quote-info {
                        text-align: left;
                    }
                    
                    body[dir="ltr"] .quote-info {
                        text-align: right;
                    }
                    
                    .quote-title {
                        font-size: 24px;
                        font-weight: 800;
                        color: ${safeTextColor};
                        margin: 0 0 10px 0;
                        letter-spacing: -0.5px;
                    }
                    
                    .quote-meta-item {
                        font-size: 13px;
                        color: ${safeTextColor}c0;
                        margin: 3px 0;
                    }
                    
                    .details-grid {
                        display: grid;
                        grid-template-cols: 1fr 1fr;
                        gap: 20px;
                        margin-bottom: 40px;
                        background-color: ${safeCardBgColor};
                        border: 1px solid ${safeTextColor}10;
                        border-radius: 12px;
                        padding: 20px;
                    }
                    
                    .details-col h3 {
                        font-size: 12px;
                        font-weight: 700;
                        color: ${safeTextColor}70;
                        text-transform: uppercase;
                        letter-spacing: 1px;
                        margin: 0 0 8px 0;
                    }
                    
                    .details-col p {
                        font-size: 15px;
                        font-weight: 600;
                        color: ${safeTextColor};
                        margin: 4px 0;
                    }
                    
                    table {
                        width: 100%;
                        border-collapse: collapse;
                        margin-bottom: 40px;
                    }
                    
                    th {
                        background-color: ${safePrimaryColor};
                        color: ${safeCardBgColor};
                        font-weight: 700;
                        font-size: 13px;
                        text-align: right;
                        padding: 12px 16px;
                        border-bottom: 2px solid ${safePrimaryColor};
                    }
                    
                    body[dir="ltr"] th {
                        text-align: left;
                    }
                    
                    td {
                        padding: 14px 16px;
                        border-bottom: 1px solid ${safeTextColor}10;
                        font-size: 14px;
                        color: ${safeTextColor}d0;
                    }
                    
                    tr:nth-child(even) td {
                        background-color: ${safeCardBgColor}50;
                    }
                    
                    .item-name {
                        font-weight: 700;
                        color: ${safeTextColor};
                    }
                    
                    .item-details {
                        font-size: 11px;
                        color: ${safeTextColor}80;
                        margin-top: 3px;
                    }
                    
                    .summary-wrapper {
                        display: flex;
                        justify-content: flex-end;
                    }
                    
                    .terms {
                        margin-top: 50px;
                        border-top: 1px solid ${safeTextColor}20;
                        padding-top: 20px;
                        font-size: 12px;
                        color: ${safeTextColor}80;
                        text-align: center;
                    }
                    
                    @media print {
                        .no-print {
                            display: none !important;
                        }
                        body {
                            padding: 0 !important;
                            margin: 0 !important;
                        }
                    }
                </style>
            </head>
            <body dir="${isHe ? 'rtl' : 'ltr'}" style="padding-bottom: 100px;">
                <div id="pdf-content-area">
                    <div class="watermark"></div>
                    <div class="header">
                        <div class="logo-container">
                            <img src="https://res.cloudinary.com/md6mhfhd/image/upload/v1787038447/ayala_catering/menu-images/logo.jpg" alt="Ayala Logo" class="brand-logo-img" />
                            <div>
                                <h1 class="business-title">${businessName}</h1>
                                <p class="business-subtitle">${isHe ? 'קייטרינג חלבי בוטיק ומגשי אירוח מעוצבים' : 'Boutique Dairy Catering & Designed Platters'}</p>
                            </div>
                        </div>
                        <div class="quote-info">
                            <h2 class="quote-title">${titleText}</h2>
                            <div class="quote-meta-item"><strong>${isHe ? 'מספר הצעה:' : 'Quote No:'}</strong> #${quoteNo}</div>
                            <div class="quote-meta-item"><strong>${isHe ? 'תאריך:' : 'Date:'}</strong> ${dateStr}</div>
                        </div>
                    </div>
                    
                    <div class="details-grid">
                        <div class="details-col">
                            <h3>${isHe ? 'פרטי הלקוח' : 'Customer Details'}</h3>
                            <p><strong>${isHe ? 'שם:' : 'Name:'}</strong> ${safeCustomerName}</p>
                            <p><strong>${isHe ? 'טלפון:' : 'Phone:'}</strong> ${safeCustomerPhone}</p>
                        </div>
                        <div class="details-col">
                            <h3>${isHe ? 'פרטי האירוע' : 'Event Details'}</h3>
                            <p><strong>${isHe ? 'סוג אירוע:' : 'Event Type:'}</strong> ${safeEventType}</p>
                            <p><strong>${isHe ? 'תאריך אירוע:' : 'Event Date:'}</strong> ${escapeHtml(dateStr)}</p>
                        </div>
                    </div>
                    
                    <table>
                        <thead>
                            <tr>
                                <th style="width: ${quoteShowItemPrices ? '50%' : '70%'}; text-align: ${isHe ? 'right' : 'left'}">${isHe ? 'פריט' : 'Item'}</th>
                                <th style="width: ${quoteShowItemPrices ? '15%' : '30%'}; text-align: center;">${isHe ? 'כמות' : 'Qty'}</th>
                                ${quoteShowItemPrices ? `
                                    <th style="width: 17%; text-align: ${isHe ? 'left' : 'right'}">${isHe ? 'מחיר יחידה' : 'Unit Price'}</th>
                                    <th style="width: 18%; text-align: ${isHe ? 'left' : 'right'}">${isHe ? 'סה"כ' : 'Total'}</th>
                                ` : ''}
                            </tr>
                        </thead>
                        <tbody>
                `;
                
                quoteItems.forEach((item) => {
                    const itemName = escapeHtml(isHe ? item.name : (item.name_en || item.name));
                    const modsHtml = item.selected_modifications && item.selected_modifications.length > 0
                        ? `<div class="item-details">↳ ${escapeHtml(item.selected_modifications.join(', '))}</div>`
                        : '';
                    const itemNotesHtml = item.notes ? `<div class="item-details">↳ "${escapeHtml(item.notes)}"</div>` : '';
                    const unitPrice = Number(item.price || 0);
                    const lineTotal = unitPrice * Number(item.quantity || 1);
                    
                    html += `
                        <tr>
                            <td style="text-align: ${isHe ? 'right' : 'left'}">
                                <div class="item-name">${itemName}</div>
                                ${modsHtml}
                                ${itemNotesHtml}
                            </td>
                            <td style="text-align: center; font-weight: 600;">${Number(item.quantity || 1)}</td>
                            ${quoteShowItemPrices ? `
                                <td style="text-align: ${isHe ? 'left' : 'right'}; font-weight: 500;">
                                    ${unitPrice > 0 ? `₪${unitPrice.toFixed(2)}` : '-'}
                                </td>
                                <td style="text-align: ${isHe ? 'left' : 'right'}; font-weight: 700;">
                                    ${lineTotal > 0 ? `₪${lineTotal.toFixed(2)}` : '-'}
                                </td>
                            ` : ''}
                        </tr>
                    `;
                });
                
                html += `
                        </tbody>
                    </table>
                    
                    <div class="summary-wrapper">
                        <div style="background-color: ${safePrimaryColor}08; border: 1.5px solid ${safePrimaryColor}30; border-radius: 14px; padding: 20px 24px; min-width: 300px; text-align: ${isHe ? 'right' : 'left'}; font-family: 'Assistant', sans-serif;">
                            ${quoteShowItemPrices && totalDiscount === 0 ? `
                                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; font-size: 13px; color: #78716c;">
                                    <span>${isHe ? 'סכום פריטים:' : 'Items Subtotal:'}</span>
                                    <span style="font-weight: 700; font-size: 14px;">₪${Number(totalSubtotal || 0).toFixed(2)}</span>
                                </div>
                            ` : ''}
                            ${totalDiscount > 0 ? `
                                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; font-size: 13px; color: #78716c;">
                                    <span>${isHe ? 'סכום לפני הנחה:' : 'Original Amount:'}</span>
                                    <span style="text-decoration: line-through; color: #9ca3af; font-weight: 700; font-size: 14px;">₪${Number(totalSubtotal || 0).toFixed(2)}</span>
                                </div>
                                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; font-size: 13px; color: #d97706; font-weight: 700;">
                                    <span>${isHe ? `אחוזי הנחה (${quoteDiscountPercent}%):` : `Discount (${quoteDiscountPercent}%):`}</span>
                                    <span>-₪${Number(totalDiscount || 0).toFixed(2)}</span>
                                </div>
                                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; font-size: 13px; color: #16a34a; font-weight: 700; border-bottom: 1px dashed #d1d5db; padding-bottom: 6px;">
                                    <span>${isHe ? 'סכום לאחר הנחה:' : 'Amount After Discount:'}</span>
                                    <span>₪${(Number(totalSubtotal || 0) - Number(totalDiscount || 0)).toFixed(2)}</span>
                                </div>
                            ` : ''}

                            ${deliveryFeeNum > 0 ? `
                                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; font-size: 13px; color: #4b5563;">
                                    <span>🚚 ${isHe ? 'דמי משלוח (חלק מהמחיר):' : 'Delivery Fee (Included):'}</span>
                                    <span style="font-weight: 700;">₪${deliveryFeeNum.toFixed(2)}</span>
                                </div>
                            ` : ''}

                            ${quoteWantsSetup ? `
                                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; font-size: 13px; color: #4b5563;">
                                    <span>✨ ${isHe ? 'שירותי עריכה ופינוי (חלק מהמחיר):' : 'Setup & Cleanup (Included):'}</span>
                                    <span style="font-weight: 700;">₪1,000.00</span>
                                </div>
                            ` : ''}

                            <div style="border-top: 1.5px solid ${safePrimaryColor}30; margin-top: 10px; padding-top: 10px;">
                                <div style="font-size: 12px; font-weight: 700; color: ${safeTextColor}a0; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 4px;">
                                    ${isHe ? 'שורה תחתונה / סה"כ לתשלום:' : 'Bottom Line / Total Price:'}
                                </div>
                                <div style="font-size: 28px; font-weight: 800; color: ${safePrimaryColor}; font-family: 'Playfair Display', serif;">
                                    ₪${Number(totalFinal || 0).toFixed(2)}
                                </div>
                            </div>
                        </div>
                    </div>

                    ${quoteNotes ? `
                        <div style="margin-top: 25px; padding: 14px 18px; background-color: ${safePrimaryColor}08; border-right: 4px solid ${safePrimaryColor}; border-radius: 10px; font-size: 13px; color: ${safeTextColor}; text-align: ${isHe ? 'right' : 'left'};">
                            <strong style="color: ${safePrimaryColor}; font-size: 13px; display: block; margin-bottom: 5px;">
                                📌 ${isHe ? 'הערות ודגשים להצעה:' : 'Notes & Special Instructions:'}
                            </strong>
                            <div style="white-space: pre-wrap; line-height: 1.5; font-size: 13px;">${safeQuoteNotes}</div>
                        </div>
                    ` : ''}
                    
                    <div class="terms">
                        <p>${isHe ? `תודה שבחרתם באיילה פשוט טעים! • הצעת המחיר בתוקף ל-30 ימים • תנאי תשלום: 1/3 מקדמה לאישור ההזמנה, היתרה ביום האירוע • טלפון: ${escapeHtml(publicContact.phoneDisplay)}${contactEmailPart}` : `Thank you for choosing Ayala Simply Delicious! • Quote valid for 30 days • Payment: 1/3 deposit to confirm order, balance due on event day • Phone: ${escapeHtml(publicContact.phoneDisplay)}${contactEmailPart}`}</p>
                    </div>
                </div>

                <!-- Floating Bottom Action Bar (Icon-Only) -->
                <div class="floating-action-bar no-print">
                    <button id="btn-download-pdf" class="floating-btn-icon btn-pdf" title="${isHe ? 'שמירה / הדפסה ל-PDF' : 'Save / Print PDF'}">
                        <svg class="btn-icon-svg" xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><path d="M12 18v-6"/><path d="m9 15 3 3 3-3"/></svg>
                    </button>
                    <a href="https://wa.me/${formattedPhone}?text=${encodeURIComponent(shareMessageText)}" target="_blank" rel="noopener noreferrer" class="floating-btn-icon btn-whatsapp" title="${isHe ? 'שליחה בוואטסאפ ללקוח' : 'Send WhatsApp'}">
                        <svg class="btn-icon-svg" xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946C.06 5.348 5.397.01 12.008.01c3.202.001 6.212 1.246 8.477 3.514 2.266 2.268 3.507 5.28 3.505 8.484-.004 6.657-5.34 11.997-11.953 11.997-2.005-.001-3.973-.502-5.724-1.455L0 24zm6.59-4.846c1.6.95 3.188 1.449 4.625 1.45 5.326.002 9.66-4.322 9.663-9.654.002-2.585-1.005-5.01-2.835-6.84C16.25 2.28 13.824 1.272 11.24 1.27c-5.328 0-9.664 4.321-9.667 9.656-.001 1.544.412 3.052 1.196 4.385l-.974 3.556 3.649-.957z"/></svg>
                    </a>
                    <button id="btn-print" class="floating-btn-icon btn-secondary" title="${isHe ? 'הדפסת הצעת מחיר' : 'Print Quote'}">
                        <svg class="btn-icon-svg" xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
                    </button>
                    ${mintedQuoteUrl ? `<button id="btn-copy-link" class="floating-btn-icon btn-secondary" title="${isHe ? 'העתקת קישור להצעה' : 'Copy Quote Link'}">
                        <svg class="btn-icon-svg" xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                    </button>` : ''}
                </div>

                <script>
                    document.getElementById('btn-print').addEventListener('click', function() {
                        window.print();
                    });

                    document.getElementById('btn-download-pdf').addEventListener('click', function() {
                        window.print();
                    });

                    var copyBtn = document.getElementById('btn-copy-link');
                    if (copyBtn) {
                        copyBtn.addEventListener('click', function() {
                            var quoteUrl = ${JSON.stringify(mintedQuoteUrl).replace(/</g, '\\u003c')};
                            if (!quoteUrl) return;
                            if (navigator.clipboard) {
                                navigator.clipboard.writeText(quoteUrl);
                            } else {
                                var el = document.createElement('textarea');
                                el.value = quoteUrl;
                                document.body.appendChild(el);
                                el.select();
                                document.execCommand('copy');
                                document.body.removeChild(el);
                            }
                        });
                    }
                </script>
            </body>
            </html>
            `;
            
            printWindow.document.write(html);
            printWindow.document.close();
        }

        const orderId = quoteOrder.id || '';
        const customerName = quoteOrder.customer_name || '';
        const customerPhone = quoteOrder.customer_phone || '';

        setQuoteOrder(null);
        await loadOrders();

        setQuoteSuccessData({
            isOpen: true,
            orderId,
            quoteUrl: mintedQuoteUrl,
            customerName,
            customerPhone
        });
    };

    const handleDeleteOrder = (orderId: string) => {
        setConfirmation({
            isOpen: true,
            title: language === 'he' ? 'מחיקת הזמנה' : 'Delete Order',
            message: language === 'he' ? 'האם אתה בטוח שברצונך למחוק הזמנה זו לצמיתות? פעולה זו אינה הפיכה.' : 'Are you sure you want to delete this order permanently? This action cannot be undone.',
            isDestructive: true,
            onConfirm: async () => {
                try {
                    await api.deleteAdminOrder(orderId);
                    setOrders(prev => prev.filter(o => o.id !== orderId));
                } catch (e: unknown) {
                    console.error("Error deleting order:", e);
                    setFeedback({
                        isOpen: true,
                        type: 'error',
                        title: language === 'he' ? 'שגיאה' : 'Error',
                        message: getErrorMessage(e, language === 'he' ? 'שגיאה במחיקת ההזמנה.' : 'Error deleting order.')
                    });
                } finally {
                    closeConfirmation();
                }
            }
        });
    };

    // Tab state and controls
    const [activeTab, setActiveTab] = useState(initialTab);
    const tabsContainerRef = React.useRef<HTMLDivElement>(null);
    const tabHeadersContainerRef = React.useRef<HTMLDivElement>(null);
    const isScrolling = React.useRef(false);

    useEffect(() => {
        if (targetOrderId) {
            setActiveTab(0);
            setExpandedOrders(prev => ({ ...prev, [targetOrderId]: true }));
            setOrderStatusFilter('all');
        }
    }, [targetOrderId]);

    // Reset page scroll position to 0 on activeTab change
    useEffect(() => {
        window.scrollTo({ top: 0, behavior: 'instant' });
        
        // Also run a small timeout to make sure it scrolls to top after browser paint/state load
        const timer = setTimeout(() => {
            window.scrollTo({ top: 0, behavior: 'instant' });
        }, 100);
        
        return () => clearTimeout(timer);
    }, [activeTab]);

    const TABS = [
        { id: 'orders', label: language === 'he' ? 'הזמנות נכנסות' : 'Incoming Orders', icon: ShoppingBag },
        { id: 'menu', label: language === 'he' ? 'ניהול תפריט ומלאי' : 'Menu & Inventory', icon: Pencil },
        { id: 'calculator', label: language === 'he' ? 'מחשבון כמויות' : 'Calculator Config', icon: Calculator },
        { id: 'media', label: language === 'he' ? 'מדיה וביקורות' : 'Gallery & Reviews', icon: ImageIcon },
        { id: 'settings', label: language === 'he' ? 'הגדרות ועיצוב' : 'Settings & Themes', icon: Settings }
    ];

    const handleScroll = () => {
        if (isScrolling.current || !tabsContainerRef.current) return;
        const container = tabsContainerRef.current;
        const scrollLeft = Math.abs(container.scrollLeft);
        const width = container.clientWidth;
        if (width === 0) return;
        const index = Math.round(scrollLeft / width);
        const newActiveTab = Math.min(Math.max(0, index), TABS.length - 1);
        if (newActiveTab !== activeTab) {
            setActiveTab(newActiveTab);
        }
    };

    const handleTabClick = (index: number) => {
        if (!tabsContainerRef.current) return;
        isScrolling.current = true;
        setActiveTab(index);
        const container = tabsContainerRef.current;
        const width = container.clientWidth;
        const isRtl = document.documentElement.dir === 'rtl';
        const targetScroll = isRtl ? -(index * width) : (index * width);
        
        container.scrollTo({
            left: targetScroll,
            behavior: 'smooth'
        });

        setTimeout(() => {
            isScrolling.current = false;
        }, 500);
    };

    useEffect(() => {
        const handleResize = () => {
            if (!tabsContainerRef.current) return;
            const container = tabsContainerRef.current;
            const width = container.clientWidth;
            const isRtl = document.documentElement.dir === 'rtl';
            const targetScroll = isRtl ? -(activeTab * width) : (activeTab * width);
            container.scrollLeft = targetScroll;
        };
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, [activeTab]);

    useEffect(() => {
        if (tabHeadersContainerRef.current) {
            const activeBtn = tabHeadersContainerRef.current.children[activeTab] as HTMLElement;
            if (activeBtn) {
                activeBtn.scrollIntoView({
                    behavior: 'smooth',
                    block: 'nearest',
                    inline: 'center'
                });
            }
        }
    }, [activeTab]);

    // About Us State
    const [storyHe, setStoryHe] = useState('');
    const [storyEn, setStoryEn] = useState('');

    useEffect(() => {
        if (aboutUs) {
            setStoryHe(aboutUs.story_he || '');
            setStoryEn(aboutUs.story_en || '');
        }
    }, [aboutUs]);

    // Coupon State
    const [coupons, setCoupons] = useState<Coupon[]>([]);
    const [newCoupon, setNewCoupon] = useState<Partial<Coupon>>({
        code: '', discount_type: 'percentage', discount_value: 10, is_active: true, usage_limit: null
    });

    const loadCoupons = useCallback(async () => {
        const data = await getCoupons();
        setCoupons(data);
    }, [getCoupons]);

    const handleCreateCoupon = async () => {
        if (!newCoupon.code || !newCoupon.discount_value) return;
        await createCoupon(newCoupon as Coupon);
        setNewCoupon({ code: '', discount_type: 'percentage', discount_value: 10, is_active: true, usage_limit: null });
        loadCoupons();
    };

    // Confirmation Modal State
    const [confirmation, setConfirmation] = useState<{
        isOpen: boolean;
        title: string;
        message: string;
        onConfirm: () => void;
        isDestructive?: boolean;
    }>({ isOpen: false, title: '', message: '', onConfirm: () => { } });

    const closeConfirmation = () => setConfirmation(prev => ({ ...prev, isOpen: false }));

    const loadOrders = useCallback(async () => {
        setLoadingOrders(true);
        try {
            const { orders: fetchedOrders, telemetrySummary: summary } = await api.fetchAdminOrders();
            setOrders(fetchedOrders || []);
            setTelemetrySummary(summary || []);
        } catch (e: unknown) {
            console.error("Error loading orders:", e);
            setFeedback({
                isOpen: true,
                type: 'error',
                title: language === 'he' ? 'שגיאת טעינת הזמנות' : 'Failed Loading Orders',
                message: getErrorMessage(e, language === 'he' ? 'נדרשת התחברות מנהל תקינה.' : 'Valid admin session required.'),
            });
        } finally {
            setLoadingOrders(false);
        }
    }, [language]);

    // Ensure the view starts at the top and unmasked admin prices are hydrated when entering admin mode
    useEffect(() => {
        window.scrollTo({ top: 0, behavior: 'instant' });
        void hydrateAdminMenu();
        loadCoupons();
        loadOrders();
        loadAdminReviews();
        loadAdminSettings();
        void loadPushStatus();
    }, [hydrateAdminMenu, loadCoupons, loadOrders, loadAdminReviews, loadAdminSettings, loadPushStatus]);

    const cleanPhoneForWhatsapp = (phone: string) => {
        let cleaned = phone.replace(/\D/g, '');
        if (cleaned.startsWith('05')) {
            cleaned = '972' + cleaned.substring(1);
        } else if (cleaned.startsWith('5') && cleaned.length === 9) {
            cleaned = '972' + cleaned;
        }
        return cleaned;
    };

    const handleUpdateOrderStatus = async (orderId: string, newStatus: string) => {
        const order = orders.find(o => o.id === orderId);
        try {
            let updatedPrice = order?.total_price || 0;
            let updatedSubtotal = order?.subtotal || 0;

            if (newStatus === 'approved' && (!updatedPrice || updatedPrice === 0) && order?.items) {
                updatedSubtotal = order.items.reduce((sum: number, item: CartItem) => {
                    let p = item.price || 0;
                    if (!p || p === 0) {
                        const menuI = menuItems.find(m => m.id === item.id || m.name === item.name);
                        if (menuI) p = menuI.price;
                    }
                    return sum + (p * (item.quantity || 1));
                }, 0);
                const disc = order.discount_amount || 0;
                const deliv = order.delivery_fee || 0;
                const setup = order.wants_setup ? 1000 : 0;
                updatedPrice = Math.max(0, updatedSubtotal - disc + deliv + setup);
            }

            const res = await api.updateAdminOrder({
                id: orderId,
                status: newStatus as Order['status'],
                ...(updatedSubtotal > 0 ? { total_price: updatedPrice, subtotal: updatedSubtotal } : {}),
            });
            setOrders(prev => prev.map(o => o.id === orderId ? (res.order || { ...o, status: newStatus as Order['status'], total_price: updatedPrice || o.total_price, subtotal: updatedSubtotal || o.subtotal }) : o));

            if (order && (newStatus === 'approved' || newStatus === 'cancelled') && order.customer_phone) {
                const partialId = order.reference_code || orderId.slice(0, 8);
                const cleanPhone = cleanPhoneForWhatsapp(order.customer_phone);
                if (cleanPhone) {
                    const text = newStatus === 'approved'
                        ? (language === 'he'
                            ? `היי ${order.customer_name}, שמחה לבשר לך שבקשה מס' #${partialId} בקייטרינג של איילה אושרה! 🍽️`
                            : `Hi ${order.customer_name}, happy to let you know your request #${partialId} with Ayala Catering is confirmed! 🍽️`)
                        : (language === 'he'
                            ? `היי ${order.customer_name}, בקשה מס' #${partialId} בקייטרינג של איילה בוטלה. במידה ויש שאלות, ניתן ליצור קשר.`
                            : `Hi ${order.customer_name}, your request #${partialId} with Ayala Catering has been cancelled. Feel free to contact us.`);
                    window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
                }
            }
        } catch (e: unknown) {
            console.error("Error updating order status:", e);
            setFeedback({
                isOpen: true,
                type: 'error',
                title: language === 'he' ? 'שגיאה בעדכון' : 'Update Error',
                message: getErrorMessage(e, 'Error updating order'),
            });
        }
    };

    const handleMarkHandoffConfirmed = async (orderId: string) => {
        try {
            const res = await api.updateAdminOrder({ id: orderId, handoff_status: 'confirmed_by_owner' });
            setOrders(prev => prev.map(o => o.id === orderId ? (res.order || { ...o, handoff_status: 'confirmed_by_owner' }) : o));
        } catch (err: unknown) {
            setFeedback({
                isOpen: true,
                type: 'error',
                title: language === 'he' ? 'שגיאה' : 'Error',
                message: getErrorMessage(err, 'Could not update handoff status'),
            });
        }
    };

    const handleCopyScopedLink = async (orderId: string) => {
        try {
            const res = await api.updateAdminOrder({ id: orderId, mint_share_token: true });
            if (res.quote_url) {
                await navigator.clipboard?.writeText(res.quote_url);
                setFeedback({
                    isOpen: true,
                    type: 'success',
                    title: language === 'he' ? 'קישור הועתק' : 'Link Copied',
                    message: language === 'he'
                        ? 'נוצר קישור מאובטח ומוגבל בזמן עבור הלקוח והועתק ללוח.'
                        : 'A scoped expiring customer quote link was generated and copied to clipboard.',
                });
            }
        } catch (err: unknown) {
            setFeedback({
                isOpen: true,
                type: 'error',
                title: language === 'he' ? 'שגיאה' : 'Error',
                message: getErrorMessage(err, 'Could not generate quote link'),
            });
        }
    };

    const handleModerateReview = async (id: string, status: 'approved' | 'rejected') => {
        try {
            await moderateReview(id, status);
            setAdminReviews(prev => prev.map(r => r.id === id ? { ...r, status } : r));
        } catch (err: unknown) {
            setFeedback({
                isOpen: true,
                type: 'error',
                title: language === 'he' ? 'שגיאה' : 'Error',
                message: getErrorMessage(err, 'Failed moderating review'),
            });
        }
    };

    const handleDeleteReview = (id: string) => {
        setConfirmation({
            isOpen: true,
            title: language === 'he' ? 'מחיקת חוות דעת' : 'Delete Review',
            message: language === 'he' ? 'האם אתה בטוח שברצונך למחוק חוות דעת זו?' : 'Are you sure you want to delete this review?',
            isDestructive: true,
            onConfirm: async () => {
                await deleteReview(id);
                setAdminReviews(prev => prev.filter(r => r.id !== id));
            }
        });
    };

    const handleDeleteCoupon = (code: string) => {
        setConfirmation({
            isOpen: true,
            title: language === 'he' ? 'מחיקת קופון' : 'Delete Coupon',
            message: language === 'he' ? 'האם אתה בטוח שברצונך למחוק קופון זה? פעולה זו אינה הפיכה.' : 'Are you sure you want to delete this coupon? This action cannot be undone.',
            isDestructive: true,
            onConfirm: async () => {
                await deleteCoupon(code);
                loadCoupons();
            }
        });
    };

    // Feedback Modal State
    const [feedback, setFeedback] = useState<{
        isOpen: boolean;
        type: FeedbackType;
        title: string;
        message: string;
    }>({ isOpen: false, type: 'info', title: '', message: '' });

    const closeFeedback = () => setFeedback(prev => ({ ...prev, isOpen: false }));

    // Handle Back Button for Modals
    useBackButton(!!editingItem, () => setEditingItem(null));
    useBackButton(isAddModalOpen, () => setIsAddModalOpen(false));

    // Edit State
    const [editPrice, setEditPrice] = useState(0);
    const [editStatus, setEditStatus] = useState(true);
    const [editIsPremium, setEditIsPremium] = useState(false);
    const [editMods, setEditMods] = useState('');
    const [editImageUrl, setEditImageUrl] = useState('');
    const [editName, setEditName] = useState('');
    const [editNameEn, setEditNameEn] = useState('');
    const [editIsTray, setEditIsTray] = useState(false);
    const [editUnitsPerTray, setEditUnitsPerTray] = useState<number | null>(null);
    const [editDescription, setEditDescription] = useState('');
    const [editDescriptionEn, setEditDescriptionEn] = useState('');
    const [editDietaryTags, setEditDietaryTags] = useState<string[]>([]);
    const [editCategory, setEditCategory] = useState<Category>('Salads');
    const [editUnitType, setEditUnitType] = useState<UnitType>('tray');
    const [editServesMin, setEditServesMin] = useState(10);
    const [editServesMax, setEditServesMax] = useState(10);

    // Gallery state
    const [newGalleryItem, setNewGalleryItem] = useState<{
        type: 'image' | 'video';
        url: string;
        caption: string;
    }>({ type: 'image', url: '', caption: '' });
    const [videoSourceType, setVideoSourceType] = useState<'url' | 'file'>('file');

    // New Item State
    const [newItem, setNewItem] = useState<Partial<MenuItem>>({
        name: '', name_en: '', category: 'Salads', price: 0, unit_type: 'tray', description: '', description_en: '', is_premium: false, serves_min: 10, serves_max: 10, availability_status: true, tags: [], dietary_tags: [], image_url: '', is_tray: false, units_per_tray: null
    });
    const [addMods, setAddMods] = useState('');

    const catalogAudit = useMemo(() => auditMenuCatalog(menuItems || []), [menuItems]);

    const filteredItems = (menuItems || []).filter(i =>
        (i.name?.toLowerCase() || '').includes(searchTerm.toLowerCase()) ||
        (i.name_en?.toLowerCase() || '').includes(searchTerm.toLowerCase())
    );

    const handleEditClick = (item: MenuItem) => {
        setEditingItem(item);
        setEditPrice(item.price);
        setEditStatus(item.availability_status);
        setEditIsPremium(item.is_premium);
        setEditImageUrl(item.image_url || '');
        setEditName(item.name);
        setEditNameEn(item.name_en || '');
        setEditIsTray(item.is_tray || false);
        setEditUnitsPerTray(item.units_per_tray ?? null);
        setEditDescription(item.description || '');
        setEditDescriptionEn(item.description_en || '');
        setEditDietaryTags(Array.isArray(item.dietary_tags) ? item.dietary_tags : []);
        setEditCategory(item.category);
        setEditUnitType(item.unit_type);
        setEditServesMin(item.serves_min);
        setEditServesMax(item.serves_max);
        const mods = language === 'he' ? item.allowed_modifications : (item.allowed_modifications_en || item.allowed_modifications);
        setEditMods(mods ? mods.join(', ') : '');
    };

    const handleEventRatioChange = (eType: EventType, field: string, value: string) => {
        const newRatios = { ...advancedSettings.eventRatios };
        newRatios[eType] = { ...newRatios[eType], [field]: parseFloat(value) || 0 };
        updateAdvancedSettings({ eventRatios: newRatios });
    };

    const applyThemePreset = async (preset: 'classic' | 'olive' | 'midnight' | 'rosegold' | 'forest' | 'burgundy' | 'ocean') => {
        if (preset === 'classic') {
            await updateTheme({
                bg_color: '#fafaf9',
                text_color: '#1c1917',
                primary_color: '#d4af37',
                secondary_color: '#b4941f',
                header_bg_color: '#1c1917',
                header_text_color: '#ffffff',
                hero_bg_color: '#1c1917',
                card_bg_color: '#ffffff',
                card_text_color: '#1c1917'
            });
        } else if (preset === 'olive') {
            await updateTheme({
                bg_color: '#f4f6f0',
                text_color: '#2d3a1a',
                primary_color: '#5f7a36',
                secondary_color: '#8fa86b',
                header_bg_color: '#3d4b24',
                header_text_color: '#fcfbf7',
                hero_bg_color: '#3d4b24',
                card_bg_color: '#ffffff',
                card_text_color: '#2d3a1a'
            });
        } else if (preset === 'midnight') {
            await updateTheme({
                bg_color: '#0c0a09',
                text_color: '#f5f5f4',
                primary_color: '#eab308',
                secondary_color: '#ca8a04',
                header_bg_color: '#1c1917',
                header_text_color: '#ffffff',
                hero_bg_color: '#1c1917',
                card_bg_color: '#1c1917',
                card_text_color: '#f5f5f4'
            });
        } else if (preset === 'rosegold') {
            await updateTheme({
                bg_color: '#faf8f8',
                text_color: '#27272a',
                primary_color: '#e0a899',
                secondary_color: '#c48b7d',
                header_bg_color: '#18181b',
                header_text_color: '#faf8f8',
                hero_bg_color: '#18181b',
                card_bg_color: '#ffffff',
                card_text_color: '#27272a'
            });
        } else if (preset === 'forest') {
            await updateTheme({
                bg_color: '#faf6f0',
                text_color: '#2c3531',
                primary_color: '#d97706',
                secondary_color: '#b45309',
                header_bg_color: '#1e2e28',
                header_text_color: '#faf6f0',
                hero_bg_color: '#1e2e28',
                card_bg_color: '#ffffff',
                card_text_color: '#2c3531'
            });
        } else if (preset === 'burgundy') {
            await updateTheme({
                bg_color: '#fbf9f6',
                text_color: '#2d1a1e',
                primary_color: '#d4af37',
                secondary_color: '#b4941f',
                header_bg_color: '#3d1620',
                header_text_color: '#fbf9f6',
                hero_bg_color: '#3d1620',
                card_bg_color: '#ffffff',
                card_text_color: '#2d1a1e'
            });
        } else if (preset === 'ocean') {
            await updateTheme({
                bg_color: '#f0f4f8',
                text_color: '#1e293b',
                primary_color: '#0d9488',
                secondary_color: '#0f766e',
                header_bg_color: '#0f172a',
                header_text_color: '#f8fafc',
                hero_bg_color: '#0f172a',
                card_bg_color: '#ffffff',
                card_text_color: '#1e293b'
            });
        }
    };

    const handleKosherUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        try {
            const file = event.target.files?.[0];
            if (!file) return;
            setUploading(true);
            const resourceType = file.type === 'application/pdf' ? 'raw' : 'image';
            const publicUrl = await api.uploadMediaSigned(file, resourceType, `kosher_${Date.now()}`);

            await updateKosherMetadata({
                documentUrl: publicUrl,
                issuer: kosherDraftIssuer.trim() || kosherMetadata.issuer || '',
                validUntil: kosherDraftValidUntil || kosherMetadata.validUntil || null,
                verifiedAt: new Date().toISOString(),
            });
            setFeedback({
                isOpen: true,
                type: 'info',
                title: language === 'he' ? 'העלאה הושלמה' : 'Upload Complete',
                message: language === 'he' ? 'תעודת הכשרות עודכנה בהצלחה.' : 'Kosher certificate updated successfully.'
            });
        } catch (error: unknown) {
            console.error('Error uploading kosher cert:', error);
            setFeedback({
                isOpen: true,
                type: 'error',
                title: language === 'he' ? 'שגיאה' : 'Error',
                message: getErrorMessage(error, 'Upload failed')
            });
        } finally {
            setUploading(false);
        }
    };

    const handleGalleryImageUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        try {
            const file = event.target.files?.[0];
            if (!file) return;
            setUploading(true);
            const publicUrl = await api.uploadMediaSigned(file, 'image', `gallery_${Date.now()}`);
            setNewGalleryItem(prev => ({ ...prev, url: publicUrl }));
        } catch (error: unknown) {
            console.error('Error uploading gallery image:', error);
            setFeedback({
                isOpen: true,
                type: 'error',
                title: language === 'he' ? 'שגיאה' : 'Error',
                message: getErrorMessage(error, 'Upload failed')
            });
        } finally {
            setUploading(false);
        }
    };

    const getYoutubeId = (url: string) => {
        const regExp = /^.*(youtu\.be\/|v\/|u\/\w\/|embed\/|watch\?v=|&v=)([^#&?]*).*/;
        const match = url.match(regExp);
        return (match && match[2].length === 11) ? match[2] : null;
    };

    const handleGalleryVideoUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        try {
            const file = event.target.files?.[0];
            if (!file) return;

            // Size limit: 50MB
            const maxSize = 50 * 1024 * 1024;
            if (file.size > maxSize) {
                setFeedback({
                    isOpen: true,
                    type: 'warning',
                    title: language === 'he' ? 'קובץ גדול מדי' : 'File Too Large',
                    message: language === 'he' ? 'אנא בחר סרטון קטן מ-50MB.' : 'Please choose a video smaller than 50MB.'
                });
                return;
            }

            setUploading(true);
            const publicUrl = await api.uploadMediaSigned(file, 'video', `gallery_vid_${Date.now()}`);
            setNewGalleryItem(prev => ({ ...prev, url: publicUrl }));
        } catch (error: unknown) {
            console.error('Error uploading gallery video:', error);
            setFeedback({
                isOpen: true,
                type: 'error',
                title: language === 'he' ? 'שגיאה' : 'Error',
                message: getErrorMessage(error, 'Upload failed')
            });
        } finally {
            setUploading(false);
        }
    };

    const handleAddGalleryItem = async () => {
        if (!newGalleryItem.url) return;
        const item: GalleryItem = {
            id: Math.random().toString(36).substring(2, 15),
            type: newGalleryItem.type,
            url: newGalleryItem.url,
            caption: newGalleryItem.caption || undefined
        };
        await updateGallery([...(gallery || []), item]);
        setNewGalleryItem({ type: 'image', url: '', caption: '' });
    };

    const handleDeleteGalleryItem = (id: string) => {
        setConfirmation({
            isOpen: true,
            title: language === 'he' ? 'מחיקת פריט מהגלריה' : 'Delete Gallery Item',
            message: language === 'he' ? 'האם אתה בטוח שברצונך למחוק פריט זה מהגלריה?' : 'Are you sure you want to delete this item from the gallery?',
            isDestructive: true,
            onConfirm: async () => {
                await updateGallery((gallery || []).filter(i => i.id !== id));
            }
        });
    };

    const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>, isEdit: boolean) => {
        const file = event.target.files?.[0];
        if (!file) return;

        if (file.size > 5 * 1024 * 1024) {
            setFeedback({
                isOpen: true,
                type: 'warning',
                title: language === 'he' ? 'קובץ גדול מדי' : 'File Too Large',
                message: language === 'he' ? 'אנא בחר תמונה קטנה מ-5MB.' : 'Please choose an image smaller than 5MB.'
            });
            return;
        }

        const prevUrl = isEdit ? editImageUrl : newItem.image_url;
        // Instant local preview for smooth, immediate visual feedback
        const previewObjectUrl = URL.createObjectURL(file);
        if (isEdit) {
            setEditImageUrl(previewObjectUrl);
        } else {
            setNewItem(prev => ({ ...prev, image_url: previewObjectUrl }));
        }

        try {
            setUploading(true);
            const publicUrl = await api.uploadMediaSigned(file, 'image', `dish_${Date.now()}`);

            if (isEdit) {
                setEditImageUrl(publicUrl);
            } else {
                setNewItem(prev => ({ ...prev, image_url: publicUrl }));
            }

        } catch (error: unknown) {
            console.error('Error uploading image:', error);
            // Revert preview on failure
            if (isEdit) {
                setEditImageUrl(prevUrl || '');
            } else {
                setNewItem(prev => ({ ...prev, image_url: prevUrl || '' }));
            }
            setFeedback({
                isOpen: true,
                type: 'error',
                title: 'שגיאת העלאה',
                message: `Error uploading image: ${getErrorMessage(error, 'Upload failed')}`
            });
        } finally {
            setUploading(false);
            event.target.value = '';
        }
    };

    const handleEditSave = () => {
        if (!editingItem) return;
        const modsArray = editMods.split(',').map(s => s.trim()).filter(s => s.length > 0);
        const updateData: Partial<MenuItem> = {
            price: editPrice,
            availability_status: editStatus,
            is_premium: editIsPremium,
            image_url: editImageUrl,
            name: editName,
            name_en: editNameEn.trim() || undefined,
            is_tray: editIsTray,
            units_per_tray: editIsTray ? editUnitsPerTray : null,
            description: editDescription,
            description_en: editDescriptionEn.trim() || undefined,
            dietary_tags: editDietaryTags,
            category: editCategory,
            unit_type: editUnitType,
            serves_min: editServesMin,
            serves_max: editServesMax
        };
        if (language === 'he') updateData.allowed_modifications = modsArray;
        else updateData.allowed_modifications_en = modsArray;
        updateMenuItem(editingItem.id, updateData);
        setEditingItem(null);
    };

    const handleDeleteItem = () => {
        if (!editingItem) return;
        setConfirmation({
            isOpen: true,
            title: language === 'he' ? 'מחיקת מנה' : 'Delete Item',
            message: language === 'he' ? `האם אתה בטוח שברצונך למחוק את "${editingItem.name}"? פעולה זו אינה הפיכה.` : `Are you sure you want to delete "${getLocalizedItem(editingItem, language).name}"? This action cannot be undone.`,
            isDestructive: true,
            onConfirm: async () => {
                await deleteMenuItem(editingItem.id);
                setEditingItem(null);
            }
        });
    };

    const handleAddSave = async () => {
        if (!newItem.name || !newItem.price) return;
        const modsArray = addMods.split(',').map(s => s.trim()).filter(s => s.length > 0);
        const itemToSave: Omit<MenuItem, 'id'> = {
            name: newItem.name || '',
            name_en: newItem.name_en?.trim() || undefined,
            category: (newItem.category as Category) || 'Salads',
            price: Number(newItem.price),
            unit_type: (newItem.unit_type as UnitType) || 'tray',
            description: newItem.description || '',
            description_en: newItem.description_en?.trim() || undefined,
            serves_min: Number(newItem.serves_min) || 1,
            serves_max: Number(newItem.serves_max) || 1,
            is_premium: newItem.is_premium || false,
            availability_status: true,
            tags: [],
            dietary_tags: newItem.dietary_tags || [],
            allowed_modifications: modsArray,
            allowed_modifications_en: modsArray,
            image_url: newItem.image_url,
            is_tray: newItem.is_tray || false,
            units_per_tray: newItem.is_tray ? (newItem.units_per_tray ?? null) : null
        };
        await addMenuItem(itemToSave);
        setIsAddModalOpen(false);
        setNewItem({
            name: '', name_en: '', category: 'Salads', price: 0, unit_type: 'tray', description: '', description_en: '', is_premium: false, serves_min: 10, serves_max: 10, availability_status: true, tags: [], dietary_tags: [], image_url: '', is_tray: false, units_per_tray: null
        });
        setAddMods('');
    };

    return (
        <div className="p-8 bg-themeBg text-themeText min-h-screen font-sans animate-fade-in" dir={language === 'he' ? 'rtl' : 'ltr'}>

            <FeedbackModal
                isOpen={feedback.isOpen}
                onClose={closeFeedback}
                title={feedback.title}
                message={feedback.message}
                type={feedback.type}
            />

            <ConfirmationModal
                isOpen={confirmation.isOpen}
                onClose={closeConfirmation}
                onConfirm={confirmation.onConfirm}
                title={confirmation.title}
                message={confirmation.message}
                isDestructive={confirmation.isDestructive}
                confirmText={language === 'he' ? 'מחק' : 'Delete'}
                cancelText={language === 'he' ? 'ביטול' : 'Cancel'}
            />

            <div className="flex justify-between items-center mb-6 gap-4 text-start">
                <h1 className="text-3xl font-serif font-bold text-themeText">{t.title}</h1>
                <button onClick={onExit} className="flex items-center gap-2 bg-themeHeaderBg text-themeHeaderTxt px-5 py-2.5 rounded-xl hover:opacity-90 transition shadow-md font-bold text-sm">
                    <LogOut size={16} />
                    <span>{t.exit}</span>
                </button>
            </div>

            {!isInstalledPwa && !installBannerDismissed && (
                <div className="mb-6 bg-themeCardBg border border-themePrimary/30 rounded-2xl p-4 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-start">
                    <div className="flex items-start gap-3">
                        <div className="p-2.5 rounded-xl bg-themePrimary/15 text-themePrimary shrink-0">
                            <Smartphone size={20} />
                        </div>
                        <div className="space-y-0.5">
                            <p className="font-bold text-sm text-themeText">
                                {language === 'he' ? 'התקנת ממשק הניהול כאפליקציה בנייד' : 'Install Admin as an App'}
                            </p>
                            <p className="text-xs text-themeText/70 leading-relaxed">
                                {canInstallPwa
                                    ? (language === 'he'
                                        ? 'התקיני אייקון מהיר במסך הבית לגישה ישירה וקבלת התראות Push על הזמנות חדשות.'
                                        : 'Install a Home Screen icon for quick access and new order push notifications.')
                                    : (language === 'he'
                                        ? 'להתקנה ידנית באנדרואיד: פתחי ב-Chrome, לחצי על תפריט 3 הנקודות (⋮) למעלה ← "הוסף למסך הבית" / "התקן אפליקציה".'
                                        : 'To install manually on Android: open in Chrome, tap the 3-dots menu (⋮) -> "Add to Home Screen" / "Install app".')}
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                        {canInstallPwa && (
                            <button
                                type="button"
                                onClick={handleInstallPwa}
                                disabled={installingPwa}
                                className="flex items-center gap-2 bg-themePrimary text-themeHeaderBg px-4 py-2 rounded-xl font-bold text-xs hover:opacity-90 transition shadow-sm disabled:opacity-60"
                            >
                                {installingPwa ? <Loader2 size={14} className="animate-spin" /> : <Smartphone size={14} />}
                                <span>{language === 'he' ? 'התקן כאפליקציה' : 'Install App'}</span>
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => setInstallBannerDismissed(true)}
                            aria-label={language === 'he' ? 'סגירה' : 'Dismiss'}
                            className="p-2 rounded-lg text-themeText/50 hover:text-themeText hover:bg-themeBg transition"
                        >
                            <X size={16} />
                        </button>
                    </div>
                </div>
            )}

            {/* Sticky Tabs Navigation Bar */}
            <div className="sticky top-[72px] md:top-0 z-30 bg-themeBg/95 backdrop-blur-md border-b border-themeText/10 -mx-8 px-8 py-3 mb-8 shadow-sm">
                <div ref={tabHeadersContainerRef} className="flex gap-2 justify-start md:justify-center overflow-x-auto scrollbar-none py-1">
                    {TABS.map((tab, idx) => {
                        const Icon = tab.icon;
                        const isActive = activeTab === idx;
                        return (
                            <button
                                key={tab.id}
                                onClick={() => handleTabClick(idx)}
                                className={`flex items-center gap-2 px-5 py-2.5 rounded-full text-sm font-bold transition-all duration-300 shrink-0 select-none
                                    ${isActive 
                                        ? 'bg-themePrimary text-themeHeaderBg shadow-md scale-105' 
                                        : 'bg-themeCardBg text-themeText/75 border border-themeText/10 hover:border-themePrimary hover:text-themeText'
                                    }`}
                            >
                                <Icon size={16} />
                                <span>{tab.label}</span>
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Swipable Tabs Content Viewport */}
            <div 
                ref={tabsContainerRef}
                onScroll={handleScroll}
                className="flex overflow-x-auto snap-x snap-mandatory scroll-smooth scrollbar-none gap-4 pb-8"
                style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
            >
                {/* Tab 1: Orders */}
                <div className="w-full shrink-0 snap-start snap-always px-1">
                    <div className="bg-themeCardBg rounded-2xl shadow-sm border border-themeText/5 overflow-hidden text-start">
                        <div className="p-6 bg-themeHeaderBg text-themeHeaderTxt flex items-center justify-between gap-3 flex-wrap">
                            <div className="flex items-center gap-3">
                                <ShoppingBag size={20} className="text-themePrimary" />
                                <span className="font-serif font-bold text-lg">{language === 'he' ? 'הזמנות נכנסות' : 'Incoming Orders'}</span>
                                {orders.filter(o => o.status === 'pending').length > 0 && (
                                    <span className="bg-red-500 text-white text-xs font-bold px-2 py-0.5 rounded-full animate-pulse">
                                        {orders.filter(o => o.status === 'pending').length} {language === 'he' ? 'חדשות' : 'New'}
                                    </span>
                                )}
                            </div>
                        </div>
                        <div className="p-6 bg-themeBg/30 space-y-6">
                            {/* Filter bar */}
                            <div className="flex flex-wrap gap-2 border-b border-themeText/5 pb-4">
                                {[
                                    { key: 'all', label: language === 'he' ? 'הכל' : 'All' },
                                    { key: 'pending', label: language === 'he' ? 'ממתין' : 'Pending' },
                                    { key: 'approved', label: language === 'he' ? 'מאושר' : 'Approved' },
                                    { key: 'completed', label: language === 'he' ? 'הושלם' : 'Completed' },
                                    { key: 'cancelled', label: language === 'he' ? 'מבוטל' : 'Cancelled' }
                                ].map(opt => {
                                    const isActive = orderStatusFilter === opt.key;
                                    const count = opt.key === 'all' 
                                        ? orders.length
                                        : orders.filter(o => o.status === opt.key).length;
                                    return (
                                        <button
                                            key={opt.key}
                                            onClick={() => setOrderStatusFilter(opt.key)}
                                            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all duration-200 border flex items-center gap-1.5 ${
                                                isActive
                                                    ? 'bg-themePrimary text-themeHeaderBg border-themePrimary shadow-sm scale-105'
                                                    : 'bg-themeCardBg text-themeText/75 border-themeText/10 hover:border-themePrimary hover:text-themeText'
                                            }`}
                                        >
                                            <span>{opt.label}</span>
                                            <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${isActive ? 'bg-themeHeaderBg/25 text-themeHeaderBg' : 'bg-themeBg text-themeText/65'}`}>
                                                {count}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>

                            {loadingOrders ? (
                                <div className="flex justify-center py-8">
                                    <Loader2 className="animate-spin text-themePrimary" size={32} />
                                </div>
                            ) : (() => {
                                const filteredAndSorted = orders
                                    .filter(order => orderStatusFilter === 'all' || order.status === orderStatusFilter)
                                    .sort((a, b) => {
                                        if (a.status === 'completed' && b.status !== 'completed') return 1;
                                        if (a.status !== 'completed' && b.status === 'completed') return -1;
                                        const dateA = a.created_at ? new Date(a.created_at).getTime() : 0;
                                        const dateB = b.created_at ? new Date(b.created_at).getTime() : 0;
                                        return dateB - dateA;
                                    });

                                if (filteredAndSorted.length === 0) {
                                    return (
                                        <p className="text-sm text-themeText/40 italic py-4">
                                            {language === 'he' ? 'אין הזמנות התואמות לסינון זה' : 'No orders match this filter.'}
                                        </p>
                                    );
                                }

                                return (
                                    <div className="space-y-4">
                                        {filteredAndSorted.map(order => {
                                            const dateStr = order.created_at ? new Date(order.created_at).toLocaleString(language === 'he' ? 'he-IL' : 'en-US') : '';
                                            const isExpanded = !!expandedOrders[order.id!];
                                            
                                            const statusColors: Record<string, string> = {
                                                pending: 'bg-yellow-500/10 text-yellow-500 border-yellow-500/25',
                                                approved: 'bg-blue-500/10 text-blue-500 border-blue-500/25',
                                                completed: 'bg-green-500/10 text-green-500 border-green-500/25',
                                                cancelled: 'bg-red-500/10 text-red-500 border-red-500/25'
                                            };
                                            
                                            const statusLabel: Record<string, string> = {
                                                pending: language === 'he' ? 'ממתין' : 'Pending',
                                                approved: language === 'he' ? 'מאושר' : 'Approved',
                                                completed: language === 'he' ? 'הושלם' : 'Completed',
                                                cancelled: language === 'he' ? 'מבוטל' : 'Cancelled'
                                            };

                                            const partialId = order.reference_code || (order.id ? order.id.slice(0, 8) : 'NEW');
                                            const eventDateDisplay = order.event_date ? new Date(order.event_date).toLocaleDateString(language === 'he' ? 'he-IL' : 'en-US') : '-';
                                            const isDelivery = order.delivery_method === 'delivery';
                                            return (
                                                <div key={order.id} className="bg-themeCardBg p-5 rounded-xl border border-themeText/10 shadow-sm space-y-4 hover:border-themePrimary/20 transition-all text-themeText">
                                                    <div className={`flex flex-col md:flex-row justify-between items-start md:items-center gap-3 pb-3 ${isExpanded ? 'border-b border-themeText/10' : ''}`}>
                                                        <div>
                                                            <div className="flex items-center gap-2 flex-wrap">
                                                                <span className="text-sm font-bold text-themeText">#{partialId}</span>
                                                                <span className="text-xs text-themeText/65 flex items-center gap-1"><Calendar size={12} /> {dateStr}</span>
                                                                {order.handoff_status && (
                                                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-themeBg text-themeText/75 border border-themeText/15">
                                                                        {language === 'he' ? `וואטסאפ/מעקב: ${order.handoff_status}` : `Handoff: ${order.handoff_status}`}
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <div className="text-xs font-bold text-themeText/80 mt-1 flex items-center flex-wrap gap-2">
                                                                <span>{order.customer_name}</span>
                                                                <span>|</span>
                                                                <span dir="ltr">
                                                                    <a href={`tel:${order.customer_phone}`} className="hover:text-themePrimary transition-colors underline" title={language === 'he' ? 'חייג ללקוח' : 'Call Customer'}>{order.customer_phone}</a>
                                                                </span>
                                                                {order.customer_phone && (
                                                                    <a 
                                                                        href={`https://wa.me/${cleanPhoneForWhatsapp(order.customer_phone)}`} 
                                                                        target="_blank" 
                                                                        rel="noopener noreferrer"
                                                                        className="inline-flex items-center gap-1 bg-green-600/10 text-green-700 hover:bg-green-600/20 px-2 py-0.5 rounded text-[10px] transition-colors"
                                                                        title={language === 'he' ? 'שלח הודעת וואטסאפ' : 'Send WhatsApp Message'}
                                                                    >
                                                                        WhatsApp
                                                                    </a>
                                                                )}
                                                                <span>|</span>
                                                                <span className="bg-themePrimary/15 text-themeText px-2 py-0.5 rounded font-bold text-[10px]">
                                                                    {language === 'he' ? 'סוג אירוע' : 'Event Type'}: {order.event_type || (language === 'he' ? 'לא נבחר' : 'None')}
                                                                </span>
                                                            </div>
                                                            {/* v2 Full Event & Fulfillment Summary */}
                                                            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-themeText/75">
                                                                <span>
                                                                    <strong>{language === 'he' ? 'מועד האירוע:' : 'Event:'}</strong> {eventDateDisplay}{order.event_time ? ` (${order.event_time})` : ''}
                                                                </span>
                                                                <span>
                                                                    <strong>{language === 'he' ? 'אורחים:' : 'Guests:'}</strong> {order.adult_count ?? 0} {language === 'he' ? 'מבוגרים' : 'adults'}, {order.child_count ?? 0} {language === 'he' ? 'ילדים' : 'children'}
                                                                </span>
                                                                <span>
                                                                    <strong>{language === 'he' ? 'קבלת הזמנה:' : 'Fulfillment:'}</strong>{' '}
                                                                    {isDelivery
                                                                        ? `${language === 'he' ? 'משלוח' : 'Delivery'}${order.delivery_address ? ` — ${order.delivery_address}` : ''}${order.distance_km != null ? ` (${order.distance_km} km)` : ''}`
                                                                        : (language === 'he' ? 'איסוף עצמי' : 'Self-Pickup')}
                                                                </span>
                                                            </div>
                                                            {order.allergy_notes && (
                                                                <p className="mt-1.5 text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-lg">
                                                                    {language === 'he' ? 'רגישויות/אלרגיות:' : 'Allergies:'} {order.allergy_notes}
                                                                </p>
                                                            )}
                                                            {order.notes && (
                                                                <p className="mt-1 text-xs text-themeText/75">
                                                                    <strong>{language === 'he' ? 'הערות:' : 'Notes:'}</strong> {order.notes}
                                                                </p>
                                                            )}
                                                        </div>
                                                        <div className="flex items-center gap-2 md:gap-3">
                                                            <span className={`px-2.5 py-1 rounded-full text-xs font-bold border ${statusColors[order.status] || 'bg-themeBg text-themeText/80 border-themeText/10'}`}>
                                                                {statusLabel[order.status] || order.status}
                                                            </span>
                                                            <span className="text-lg font-bold text-themeText font-serif">₪{order.total_price}</span>
                                                            <button 
                                                                onClick={() => toggleOrderExpanded(order.id!)}
                                                                className="p-1.5 text-themeText/60 hover:text-themePrimary hover:bg-themeBg rounded-full transition-colors shrink-0"
                                                                title={isExpanded ? (language === 'he' ? 'צמצם פריטים' : 'Collapse Items') : (language === 'he' ? 'הצג פריטים' : 'Expand Items')}
                                                            >
                                                                {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                                                            </button>
                                                        </div>
                                                    </div>

                                                    {isExpanded && (
                                                        <div className="space-y-2 border-t border-themeText/5 pt-3 animate-fade-in">
                                                            {(order.items || []).map((item: CartItem, idx: number) => (
                                                                <div key={idx} className="text-xs text-themeText/70 flex justify-between">
                                                                    <div>
                                                                        <span className="font-bold text-themeText/90">{item.quantity}x</span> {language === 'he' ? item.name : (item.name_en || item.name)}
                                                                        {item.selected_modifications && item.selected_modifications.length > 0 && (
                                                                            <span className="text-themeText/40 block text-[10px] pl-4">
                                                                                ↳ {item.selected_modifications.join(', ')}
                                                                            </span>
                                                                        )}
                                                                        {item.notes && (
                                                                            <span className="text-themeText/40 italic block text-[10px] pl-4">
                                                                                ↳ "{item.notes}"
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <span className="font-medium text-themeText/85">₪{item.price * item.quantity}</span>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    )}

                                                    <div className={`flex flex-wrap gap-2 pt-2 justify-end ${isExpanded ? 'border-t border-themeText/10' : ''}`}>
                                                        {/* Copy Scoped Link Button */}
                                                        <button
                                                            onClick={() => handleCopyScopedLink(order.id!)}
                                                            className="p-2 bg-themeBg text-themeText border border-themeText/15 rounded-xl hover:border-themePrimary transition-all duration-200 flex items-center gap-1 text-xs font-bold"
                                                            title={language === 'he' ? 'יצירה והעתקה של קישור מאובטח ללקוח' : 'Mint & copy scoped customer quote link'}
                                                        >
                                                            <Copy size={15} />
                                                            <span>{language === 'he' ? 'קישור מאובטח' : 'Customer Link'}</span>
                                                        </button>

                                                        {order.handoff_status !== 'confirmed_by_owner' && (
                                                            <button
                                                                onClick={() => handleMarkHandoffConfirmed(order.id!)}
                                                                className="p-2 bg-emerald-500/10 text-emerald-700 border border-emerald-500/25 rounded-xl hover:bg-emerald-500/20 transition-all duration-200 flex items-center gap-1 text-xs font-bold"
                                                            >
                                                                <Check size={15} />
                                                                <span>{language === 'he' ? 'אומת מול לקוח' : 'Mark Confirmed'}</span>
                                                            </button>
                                                        )}

                                                        {/* Generate Quote PDF Button */}
                                                        <button
                                                            onClick={() => openQuoteDialog(order)}
                                                            className="p-2 bg-purple-500/10 text-purple-600 border border-purple-500/20 rounded-xl hover:bg-purple-500/20 transition-all duration-200 flex items-center justify-center gap-1.5 text-xs font-bold font-sans"
                                                            title={language === 'he' ? 'הפקת הצעת מחיר' : 'Generate Quote'}
                                                        >
                                                            <FileText size={16} />
                                                            <span>{language === 'he' ? 'הפקת הצעת מחיר' : 'Generate Quote'}</span>
                                                        </button>

                                                        {order.status !== 'approved' && order.status !== 'completed' && (
                                                            <button
                                                                onClick={() => handleUpdateOrderStatus(order.id!, 'approved')}
                                                                className="p-2 bg-blue-500/10 text-blue-500 border border-blue-500/20 rounded-xl hover:bg-blue-500/20 transition-all duration-200"
                                                                title={language === 'he' ? 'אשר הזמנה' : 'Approve Order'}
                                                            >
                                                                <Check size={18} />
                                                            </button>
                                                        )}
                                                        {order.status !== 'completed' && (
                                                            <button
                                                                onClick={() => handleUpdateOrderStatus(order.id!, 'completed')}
                                                                className="p-2 bg-green-500/10 text-green-500 border border-green-500/20 rounded-xl hover:bg-green-500/20 transition-all duration-200"
                                                                title={language === 'he' ? 'סמן כהושלם' : 'Mark as Completed'}
                                                            >
                                                                <CheckCheck size={18} />
                                                            </button>
                                                        )}
                                                        {order.status !== 'cancelled' && (
                                                            <button
                                                                onClick={() => handleUpdateOrderStatus(order.id!, 'cancelled')}
                                                                className="p-2 bg-red-500/10 text-red-500 border border-red-500/20 rounded-xl hover:bg-red-500/20 transition-all duration-200"
                                                                title={language === 'he' ? 'בטל הזמנה' : 'Cancel Order'}
                                                            >
                                                                <X size={18} />
                                                            </button>
                                                        )}
                                                        {order.status === 'cancelled' && (
                                                            <button
                                                                onClick={() => handleDeleteOrder(order.id!)}
                                                                className="p-2 bg-themeText/5 text-themeText/60 border border-themeText/10 rounded-xl hover:bg-red-500/10 hover:text-red-500 hover:border-red-500/20 transition-all duration-200"
                                                                title={language === 'he' ? 'מחק לצמיתות' : 'Delete permanently'}
                                                            >
                                                                <Trash2 size={18} />
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                );
                            })()}
                        </div>
                    </div>
                </div>

                {/* Tab 2: Menu Items */}
                <div className="w-full shrink-0 snap-start snap-always px-1 space-y-4">
                    {catalogAudit.length > 0 && (
                        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-start space-y-2 text-amber-950">
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 font-bold text-sm">
                                    <AlertTriangle size={16} className="text-amber-700" />
                                    <span>
                                        {language === 'he'
                                            ? `בדיקת תקינות קטלוג: נמצאו ${catalogAudit.length} פריטים הדורשים השלמה (תרגום לאנגלית / תמונה / פרטי הגשה)`
                                            : `Catalog Health Audit: ${catalogAudit.length} items need attention`}
                                    </span>
                                </div>
                            </div>
                            <div className="max-h-40 overflow-y-auto divide-y divide-amber-200/70 bg-white/80 rounded-xl border border-amber-200 px-3">
                                {catalogAudit.slice(0, 12).map((issue) => {
                                    const targetItem = menuItems.find((m) => m.id === issue.itemId);
                                    return (
                                        <div key={issue.itemId} className="py-2 flex items-center justify-between gap-3 text-xs">
                                            <div>
                                                <span className="font-bold">{issue.itemName}</span>
                                                <span className="text-amber-800 mx-2">• {language === 'he' ? issue.messageHe : issue.messageEn}</span>
                                            </div>
                                            {targetItem && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleEditClick(targetItem)}
                                                    className="px-2.5 py-1 rounded-lg bg-amber-700 text-white font-bold hover:bg-amber-800 shrink-0"
                                                >
                                                    {language === 'he' ? 'ערוך' : 'Edit'}
                                                </button>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                    <div className="bg-themeCardBg rounded-2xl shadow-sm border border-themeText/10 overflow-hidden text-start text-themeText">
                        <div className="p-4 border-b border-themeText/10 flex flex-col md:flex-row justify-between items-center gap-4 bg-themeBg/20">
                            <input 
                                type="text" 
                                placeholder={t.searchPlaceholder} 
                                className="w-full md:max-w-md p-2.5 border border-themeText/20 bg-themeCardBg text-themeText rounded-xl focus:border-themePrimary focus:outline-none text-sm" 
                                onChange={(e) => setSearchTerm(e.target.value)} 
                            />
                            <button 
                                onClick={() => setIsAddModalOpen(true)} 
                                className="w-full md:w-auto flex items-center justify-center gap-2 bg-themePrimary text-themeHeaderBg px-5 py-2.5 rounded-xl hover:opacity-90 transition font-bold shadow-sm shrink-0 text-sm"
                            >
                                <Plus size={18} />
                                <span>{t.addItem}</span>
                            </button>
                        </div>
                        <div className="overflow-x-auto">
                            <table className="w-full text-start">
                                <thead className="bg-themeBg text-themeText/65 text-sm border-b border-themeText/10">
                                    <tr>
                                        <th className="p-4 text-start">{t.productName}</th>
                                        <th className="p-4 text-start">{t.image}</th>
                                        <th className="p-4 text-start">{t.category}</th>
                                        <th className="p-4 text-start">{t.price}</th>
                                        <th className="p-4 text-start">{t.status}</th>
                                        <th className="p-4 text-start">{t.modifications}</th>
                                        <th className="p-4 text-start">{t.edit}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(filteredItems || []).map(item => {
                                        const localItem = getLocalizedItem(item, language);
                                        return (
                                            <tr key={item.id} className="border-b border-themeText/10 hover:bg-themeBg/40">
                                                <td className="p-4 font-bold text-themeText/95">{localItem.name}</td>
                                                <td className="p-4">
                                                    {item.image_url && (item.image_url.startsWith('http') || item.image_url.startsWith('data:') || item.image_url.startsWith('blob:')) ? (
                                                        <img 
                                                            src={item.image_url} 
                                                            alt="mini" 
                                                            className="w-10 h-10 object-cover rounded-md border border-themeText/15" 
                                                            onError={(e) => {
                                                                (e.target as HTMLImageElement).style.display = 'none';
                                                            }}
                                                        />
                                                    ) : (
                                                        <div className="w-10 h-10 bg-themeBg/40 rounded-md border border-themeText/15 flex items-center justify-center text-themeText/30">
                                                            <ImageIcon size={16} />
                                                        </div>
                                                    )}
                                                </td>
                                                <td className="p-4 text-themeText/70">{(rootT.categories as Record<string, string>)?.[item.category] || item.category}</td>
                                                <td className="p-4">₪{item.price}</td>
                                                <td className="p-4">
                                                    <span className={`px-3 py-1 rounded text-xs font-bold ${item.availability_status ? 'bg-green-500/10 text-green-500' : 'bg-red-500/10 text-red-500'}`}>
                                                        {item.availability_status ? t.active : t.outOfStock}
                                                    </span>
                                                </td>
                                                <td className="p-4 text-sm text-themeText/50 max-w-xs truncate">{localItem.modifications?.join(', ') || '-'}</td>
                                                <td className="p-4">
                                                    <button onClick={() => handleEditClick(item)} className="p-2 text-themeText/40 hover:text-themePrimary transition-colors">
                                                        <Pencil size={18} />
                                                    </button>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>

                {/* Tab 3: Calculator settings */}
                <div className="w-full shrink-0 snap-start snap-always px-1 space-y-8 text-start">
                    {/* General Calculator Settings Card */}
                    <div className="bg-themeCardBg p-6 rounded-2xl shadow-sm border border-themeText/10 relative overflow-hidden">
                        <div className="flex items-center gap-2 mb-6">
                            <div className="p-1.5 bg-themePrimary/20 rounded text-themePrimary"><Calculator size={16} /></div>
                            <h3 className="text-sm font-bold text-themeText uppercase">{t.calcSettings}</h3>
                        </div>
                        
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-8 items-start mb-6">
                            <div className="space-y-4">
                                <h4 className="text-xs font-bold text-themeText/40 uppercase tracking-wider">{t.featureMgmt}</h4>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <button
                                        onClick={() => updateFeatureFlags({ showCalculator: !featureFlags?.showCalculator })}
                                        className={`flex items-center justify-between p-3.5 rounded-xl border transition-all ${featureFlags?.showCalculator ? 'bg-themePrimary/15 border-themePrimary/30 text-themePrimary' : 'bg-themeBg border-themeText/10 text-themeText/40'}`}
                                    >
                                        <span className="text-xs font-bold">{t.showCalc}</span>
                                        {featureFlags?.showCalculator ? <ToggleRight className="text-themePrimary" /> : <ToggleLeft />}
                                    </button>
                                    <button
                                        onClick={() => updateFeatureFlags({ showAI: !featureFlags?.showAI })}
                                        className={`flex items-center justify-between p-3.5 rounded-xl border transition-all ${featureFlags?.showAI ? 'bg-themePrimary/15 border-themePrimary/30 text-themePrimary' : 'bg-themeBg border-themeText/10 text-themeText/40'}`}
                                    >
                                        <span className="text-xs font-bold">{t.showAI}</span>
                                        {featureFlags?.showAI ? <ToggleRight className="text-themePrimary" /> : <ToggleLeft />}
                                    </button>
                                </div>
                            </div>

                            <div className="space-y-4">
                                <h4 className="text-xs font-bold text-themeText/40 uppercase tracking-wider">{language === 'he' ? 'פרמטרים של המחשבון' : 'Calculator Parameters'}</h4>
                                <div className="grid grid-cols-3 gap-4">
                                    <div className="flex flex-col">
                                        <label className="text-[10px] md:text-xs text-themeText/50 font-bold block mb-1 min-h-[2.5rem] flex items-end">{t.sandwichesPerPerson}</label>
                                        <input type="number" step="0.1" value={calculationSettings?.sandwichesPerPerson || 1.5} onChange={(e) => updateCalculationSettings({ sandwichesPerPerson: parseFloat(e.target.value) })} className="w-full bg-transparent border-b border-themeText/20 text-xl font-bold pb-1 focus:outline-none focus:border-themePrimary text-themeText" />
                                    </div>
                                    <div className="flex flex-col">
                                        <label className="text-[10px] md:text-xs text-themeText/50 font-bold block mb-1 min-h-[2.5rem] flex items-end">{t.pastriesPerPerson}</label>
                                        <input type="number" step="0.1" value={calculationSettings?.pastriesPerPerson || 1.0} onChange={(e) => updateCalculationSettings({ pastriesPerPerson: parseFloat(e.target.value) })} className="w-full bg-transparent border-b border-themeText/20 text-xl font-bold pb-1 focus:outline-none focus:border-themePrimary text-themeText" />
                                    </div>
                                    <div className="flex flex-col">
                                        <label className="text-[10px] md:text-xs text-themeText/50 font-bold block mb-1 min-h-[2.5rem] flex items-end">{t.trayCapacity}</label>
                                        <input type="number" value={calculationSettings?.averageTrayCapacity || 10} onChange={(e) => updateCalculationSettings({ averageTrayCapacity: parseInt(e.target.value) })} className="w-full bg-transparent border-b border-themeText/20 text-xl font-bold pb-1 focus:outline-none focus:border-themePrimary text-themeText" />
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Advanced Calculator Settings Card */}
                    <div className="bg-themeCardBg p-6 rounded-2xl shadow-sm border border-themeText/10 text-start space-y-6">
                        <div className="flex items-center gap-2">
                            <div className="p-1.5 bg-themePrimary/20 rounded text-themePrimary"><Settings size={16} /></div>
                            <h3 className="text-sm font-bold text-themeText uppercase">{t.advCalc}</h3>
                        </div>
                        
                        <div className="border-b border-themeText/10 pb-6">
                            <h4 className="text-themeText font-bold mb-2 flex items-center gap-2 text-sm"><span className="w-2 h-6 bg-themePrimary rounded-sm"></span>{t.aiInstructions}</h4>
                            <textarea
                                value={calculationSettings?.aiCustomInstructions || ''}
                                onChange={(e) => updateCalculationSettings({ aiCustomInstructions: e.target.value })}
                                placeholder={t.aiInstructionsPlaceholder}
                                className="w-full h-32 p-3 border border-themeText/20 bg-themeCardBg text-themeText rounded-lg focus:outline-none focus:border-themePrimary text-sm resize-none"
                            />
                        </div>

                        <div className="border-b border-themeText/10 pb-6">
                            <h4 className="text-themeText font-bold mb-2 flex items-center gap-2 text-sm">
                                <span className="w-2 h-6 bg-themePrimary rounded-sm"></span>
                                {language === 'he' ? 'טקסט הודעת שירותי עריכה ופינוי (עברית)' : 'Setup & Cleanup Message (Hebrew)'}
                            </h4>
                            <textarea
                                value={calculationSettings?.setupServiceDetailsHe || ''}
                                onChange={(e) => updateCalculationSettings({ setupServiceDetailsHe: e.target.value })}
                                placeholder={language === 'he' ? 'הזן את פרטי השירות שיוצגו ללקוח בעברית...' : 'Enter setup service details in Hebrew...'}
                                className="w-full h-40 p-3 border border-themeText/20 bg-themeCardBg text-themeText rounded-lg focus:outline-none focus:border-themePrimary text-sm resize-y"
                            />
                        </div>

                        <div className="border-b border-themeText/10 pb-6">
                            <h4 className="text-themeText font-bold mb-2 flex items-center gap-2 text-sm">
                                <span className="w-2 h-6 bg-themePrimary rounded-sm"></span>
                                {language === 'he' ? 'טקסט הודעת שירותי עריכה ופינוי (אנגלית)' : 'Setup & Cleanup Message (English)'}
                            </h4>
                            <textarea
                                value={calculationSettings?.setupServiceDetailsEn || ''}
                                onChange={(e) => updateCalculationSettings({ setupServiceDetailsEn: e.target.value })}
                                placeholder={language === 'he' ? 'הזן את פרטי השירות שיוצגו ללקוח באנגלית...' : 'Enter setup service details in English...'}
                                className="w-full h-40 p-3 border border-themeText/20 bg-themeCardBg text-themeText rounded-lg focus:outline-none focus:border-themePrimary text-sm resize-y"
                            />
                        </div>

                        <div>
                            <h4 className="text-themeText font-bold mb-2 flex items-center gap-2 text-sm"><span className="w-2 h-6 bg-themePrimary rounded-sm"></span>{t.eventLogic}</h4>
                            <p className="text-[11px] text-themeText/60 italic mb-4 px-2">{t.eventLogicExpl}</p>
                            <div className="overflow-x-auto">
                                <table className="w-full border-collapse">
                                    <thead>
                                        <tr className="bg-themeHeaderBg/10 text-themeText/80 text-[10px] uppercase">
                                            <th className="p-2 text-start">{t.tableEventType}</th>
                                            <th className="p-2 text-start">{t.tableSandwiches}</th>
                                            <th className="p-2 text-start">{t.tablePastries}</th>
                                            <th className="p-2 text-start">{t.tableSalads}</th>
                                            <th className="p-2 text-start">{t.tableMains}</th>
                                            <th className="p-2 text-start">{t.tablePlatters}</th>
                                            <th className="p-2 text-start">{t.tableDesserts}</th>
                                            <th className="p-2 text-start">{t.tableDips}</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {EVENT_TYPES.map(eType => (
                                            <tr key={eType} className="border-b border-themeText/10 hover:bg-themeCardBg/30 transition-colors">
                                                <td className="p-2 font-bold text-themeText text-sm capitalize">{eType === 'basic' ? rootT.basicEvent : eType === 'plus' ? rootT.plusEvent : rootT.premiumEvent}</td>
                                                <td className="p-2"><input type="number" step="0.1" className="w-14 p-1 border border-themeText/20 bg-themeCardBg text-themeText rounded text-xs" value={advancedSettings?.eventRatios?.[eType]?.sandwiches || 0} onChange={(e) => handleEventRatioChange(eType, 'sandwiches', e.target.value)} /></td>
                                                <td className="p-2"><input type="number" step="0.1" className="w-14 p-1 border border-themeText/20 bg-themeCardBg text-themeText rounded text-xs" value={advancedSettings?.eventRatios?.[eType]?.pastries || 0} onChange={(e) => handleEventRatioChange(eType, 'pastries', e.target.value)} /></td>
                                                <td className="p-2"><input type="number" step="0.001" className="w-14 p-1 border border-themeText/20 bg-themeCardBg text-themeText rounded text-xs" value={advancedSettings?.eventRatios?.[eType]?.saladsCoverage || 0} onChange={(e) => handleEventRatioChange(eType, 'saladsCoverage', e.target.value)} /></td>
                                                <td className="p-2"><input type="number" step="0.001" className="w-14 p-1 border border-themeText/20 bg-themeCardBg text-themeText rounded text-xs" value={advancedSettings?.eventRatios?.[eType]?.mainsCoverage || 0} onChange={(e) => handleEventRatioChange(eType, 'mainsCoverage', e.target.value)} /></td>
                                                <td className="p-2"><input type="number" step="0.001" className="w-14 p-1 border border-themeText/20 bg-themeCardBg text-themeText rounded text-xs" value={advancedSettings?.eventRatios?.[eType]?.plattersCoverage || 0} onChange={(e) => handleEventRatioChange(eType, 'plattersCoverage', e.target.value)} /></td>
                                                <td className="p-2"><input type="number" step="0.001" className="w-14 p-1 border border-themeText/20 bg-themeCardBg text-themeText rounded text-xs" value={advancedSettings?.eventRatios?.[eType]?.dessertsCoverage || 0} onChange={(e) => handleEventRatioChange(eType, 'dessertsCoverage', e.target.value)} /></td>
                                                <td className="p-2"><input type="number" step="0.001" className="w-14 p-1 border border-themeText/20 bg-themeCardBg text-themeText rounded text-xs" value={advancedSettings?.eventRatios?.[eType]?.dipsCoverage || 0} onChange={(e) => handleEventRatioChange(eType, 'dipsCoverage', e.target.value)} /></td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Tab 4: Media & Reviews */}
                <div className="w-full shrink-0 snap-start snap-always px-1 space-y-8 text-start">
                    {/* Gallery Settings Card */}
                    <div className="bg-themeCardBg p-6 rounded-2xl shadow-sm border border-themeText/10">
                        <div className="flex items-center gap-2 mb-6">
                            <div className="p-1.5 bg-themePrimary/20 rounded text-themePrimary"><ImageIcon size={16} /></div>
                            <h3 className="text-sm font-bold text-themeText uppercase">{t.galleryTitle}</h3>
                        </div>
                        
                        <div className="space-y-6">
                            <div className="bg-themeBg/30 p-4 rounded-xl border border-themeText/10 space-y-4">
                                <h4 className="font-bold text-themeText text-sm">{t.addGalleryItem}</h4>
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
                                    <div>
                                        <label className="block text-xs font-bold text-themeText/60 mb-1">{t.mediaType}</label>
                                        <select
                                            value={newGalleryItem.type}
                                            onChange={(e) => setNewGalleryItem({ ...newGalleryItem, type: e.target.value as 'image' | 'video', url: '' })}
                                            className="w-full p-2.5 border border-themeText/20 bg-themeCardBg text-themeText text-sm rounded-lg"
                                        >
                                            <option value="image">{language === 'he' ? 'תמונה' : 'Image'}</option>
                                            <option value="video">{language === 'he' ? 'סרטון' : 'Video'}</option>
                                        </select>
                                    </div>
                                    <div className="md:col-span-2">
                                        <label className="block text-xs font-bold text-themeText/60 mb-1">
                                            {newGalleryItem.type === 'video' 
                                                ? (language === 'he' ? 'סרטון' : 'Video') 
                                                : (language === 'he' ? 'תמונה' : 'Image')}
                                        </label>
                                        {newGalleryItem.type === 'video' ? (
                                            <div className="space-y-2">
                                                <div className="flex gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => { setVideoSourceType('file'); setNewGalleryItem(prev => ({ ...prev, url: '' })); }}
                                                        className={`px-3 py-1.5 text-xs font-bold rounded-full border transition-all ${videoSourceType === 'file' ? 'bg-themePrimary text-themeHeaderBg border-themePrimary shadow-sm' : 'bg-themeBg text-themeText/70 hover:border-themeText/30'}`}
                                                    >
                                                        {language === 'he' ? 'העלאת קובץ' : 'Upload File'}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => { setVideoSourceType('url'); setNewGalleryItem(prev => ({ ...prev, url: '' })); }}
                                                        className={`px-3 py-1.5 text-xs font-bold rounded-full border transition-all ${videoSourceType === 'url' ? 'bg-themePrimary text-themeHeaderBg border-themePrimary shadow-sm' : 'bg-themeBg text-themeText/70 hover:border-themeText/30'}`}
                                                    >
                                                        {language === 'he' ? 'קישור URL' : 'URL Link'}
                                                    </button>
                                                </div>
                                                {videoSourceType === 'url' ? (
                                                    <input
                                                        type="text"
                                                        value={newGalleryItem.url}
                                                        onChange={(e) => setNewGalleryItem({ ...newGalleryItem, url: e.target.value })}
                                                        className="w-full p-2 border border-themeText/20 bg-themeCardBg text-themeText text-sm rounded-lg"
                                                        placeholder="https://www.youtube.com/watch?v=..."
                                                    />
                                                ) : (
                                                    <div className="flex items-center gap-4">
                                                        {newGalleryItem.url && (
                                                            <span className="text-xs text-emerald-500 font-bold bg-emerald-500/10 px-2.5 py-1.5 rounded-lg border border-emerald-500/25 truncate max-w-[150px]">
                                                                {language === 'he' ? 'סרטון הועלה' : 'Video uploaded'}
                                                            </span>
                                                        )}
                                                        <label className="flex items-center justify-center gap-2 flex-1 p-2 border-2 border-dashed border-themeText/20 rounded cursor-pointer hover:border-themePrimary transition text-themeText/60 font-bold text-xs bg-themeCardBg">
                                                            <Upload size={14} />
                                                            <span>{uploading ? '...' : (language === 'he' ? 'העלאת סרטון' : 'Upload Video')}</span>
                                                            <input type="file" accept="video/*" onChange={handleGalleryVideoUpload} className="hidden" disabled={uploading} />
                                                        </label>
                                                    </div>
                                                )}
                                            </div>
                                        ) : (
                                            <div className="flex items-center gap-4">
                                                {newGalleryItem.url && (
                                                    <img src={newGalleryItem.url} alt="Gallery Preview" className="w-10 h-10 object-cover rounded" />
                                                )}
                                                <label className="flex items-center justify-center gap-2 flex-1 p-2 border-2 border-dashed border-themeText/20 rounded cursor-pointer hover:border-themePrimary transition text-themeText/60 font-bold text-xs bg-themeCardBg">
                                                    <Upload size={14} />
                                                    <span>{uploading ? '...' : t.upload}</span>
                                                    <input type="file" accept="image/*" onChange={(e) => handleGalleryImageUpload(e)} className="hidden" disabled={uploading} />
                                                </label>
                                            </div>
                                        )}
                                    </div>
                                </div>
                                <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
                                    <div className="md:col-span-3">
                                        <label className="block text-xs font-bold text-themeText/60 mb-1">{t.caption}</label>
                                        <input
                                            type="text"
                                            value={newGalleryItem.caption}
                                            onChange={(e) => setNewGalleryItem({ ...newGalleryItem, caption: e.target.value })}
                                            className="w-full p-2.5 border border-themeText/20 bg-themeCardBg text-themeText text-sm rounded-lg"
                                            placeholder={language === 'he' ? 'לדוגמה: שולחן קינוחים מעוצב' : 'e.g. Dessert table design'}
                                        />
                                    </div>
                                    <button
                                        onClick={handleAddGalleryItem}
                                        disabled={!newGalleryItem.url || uploading}
                                        className="bg-themePrimary text-themeHeaderBg font-bold px-6 py-3 rounded-xl hover:opacity-90 transition w-full disabled:opacity-50 text-sm"
                                    >
                                        {language === 'he' ? 'הוסף לגלריה' : 'Add Item'}
                                    </button>
                                </div>
                            </div>

                            <div>
                                <h4 className="text-xs font-bold text-themeText/40 uppercase mb-3">{language === 'he' ? 'פריטים בגלריה' : 'Items in Gallery'}</h4>
                                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                                    {(gallery || []).map(item => (
                                        <div key={item.id} className="relative group bg-themeBg border border-themeText/10 rounded-xl overflow-hidden shadow-sm aspect-square flex flex-col justify-between">
                                            <div className="relative flex-1 w-full bg-themeBg/40 flex items-center justify-center overflow-hidden">
                                                {item.type === 'video' ? (
                                                    getYoutubeId(item.url) ? (
                                                        <div className="relative w-full h-full">
                                                            <img src={`https://img.youtube.com/vi/${getYoutubeId(item.url)}/hqdefault.jpg`} className="w-full h-full object-cover" alt="YouTube Preview" />
                                                            <div className="absolute inset-0 flex items-center justify-center bg-black/20">
                                                                <span className="font-bold text-red-500 text-[10px] uppercase border border-red-500 px-1.5 py-0.5 rounded bg-black/60 backdrop-blur-sm">YouTube</span>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <div className="relative w-full h-full font-bold">
                                                            <video src={item.url} className="w-full h-full object-cover" preload="metadata" muted playsInline />
                                                            <div className="absolute inset-0 flex items-center justify-center bg-black/20">
                                                                <span className="font-bold text-emerald-500 text-[10px] uppercase border border-emerald-500 px-1.5 py-0.5 rounded bg-black/60 backdrop-blur-sm">Video</span>
                                                            </div>
                                                        </div>
                                                    )
                                                ) : (
                                                    <img src={item.url} alt={item.caption} className="w-full h-full object-cover transition-transform group-hover:scale-105 duration-300" />
                                                )}
                                            </div>
                                            {item.caption && (
                                                <div className="p-1.5 text-[10px] text-themeText/60 font-medium truncate border-t border-themeText/10 bg-themeBg/30">
                                                    {item.caption}
                                                </div>
                                            )}
                                            <button
                                                onClick={() => handleDeleteGalleryItem(item.id)}
                                                className="absolute top-2 left-2 p-1.5 bg-black/60 hover:bg-red-600 text-white rounded-full transition-colors opacity-0 group-hover:opacity-100 animate-fade-in"
                                                title="Delete"
                                            >
                                                <Trash2 size={12} />
                                            </button>
                                        </div>
                                    ))}
                                    {(gallery || []).length === 0 && (
                                        <p className="text-sm text-themeText/40 italic col-span-full">No gallery items yet.</p>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Reviews Moderation Card */}
                    <div className="bg-themeCardBg p-6 rounded-2xl shadow-sm border border-themeText/10">
                        <div className="flex items-center justify-between gap-2 mb-6">
                            <div className="flex items-center gap-2">
                                <div className="p-1.5 bg-themePrimary/20 rounded text-themePrimary"><MessageSquare size={16} /></div>
                                <h3 className="text-sm font-bold text-themeText uppercase">{language === 'he' ? 'ניהול ופיקוח חוות דעת' : 'Moderate Reviews'}</h3>
                            </div>
                            <button
                                type="button"
                                onClick={loadAdminReviews}
                                className="text-xs font-bold text-themeText/70 hover:text-themePrimary flex items-center gap-1"
                            >
                                <RefreshCw size={13} />
                                <span>{language === 'he' ? 'רענן' : 'Refresh'}</span>
                            </button>
                        </div>
                        
                        <div>
                            {adminReviews.length > 0 ? (
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    {adminReviews.map(review => {
                                        const dateStr = review.created_at ? new Date(review.created_at).toLocaleDateString(language === 'he' ? 'he-IL' : 'en-US') : '';
                                        const modStatus = review.status || 'approved';
                                        return (
                                            <div key={review.id} className="bg-themeBg/40 p-4 rounded-xl border border-themeText/10 shadow-sm flex flex-col justify-between hover:border-themePrimary/20 transition-all text-themeText">
                                                <div>
                                                    <div className="flex justify-between items-start mb-2">
                                                        <div>
                                                            <div className="flex items-center gap-2">
                                                                <h5 className="font-bold text-themeText text-sm">{review.customer_name}</h5>
                                                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                                                    modStatus === 'approved'
                                                                        ? 'bg-emerald-500/15 text-emerald-700'
                                                                        : modStatus === 'rejected'
                                                                            ? 'bg-red-500/15 text-red-700'
                                                                            : 'bg-amber-500/15 text-amber-800'
                                                                }`}>
                                                                    {modStatus === 'approved'
                                                                        ? (language === 'he' ? 'מאושרת' : 'Approved')
                                                                        : modStatus === 'rejected'
                                                                            ? (language === 'he' ? 'נדחתה' : 'Rejected')
                                                                            : (language === 'he' ? 'ממתינה לאישור' : 'Pending')}
                                                                </span>
                                                            </div>
                                                            <span className="text-[10px] text-themeText/60">{dateStr}</span>
                                                        </div>
                                                        <div className="flex items-center gap-0.5">
                                                            {[...Array(5)].map((_, i) => (
                                                                <svg
                                                                    key={i}
                                                                    className={`w-4 h-4 ${i < review.rating ? 'text-themePrimary fill-themePrimary' : 'text-themeText/20 fill-themeText/20'}`}
                                                                    viewBox="0 0 20 20"
                                                                    fill="currentColor"
                                                                >
                                                                    <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                                                                </svg>
                                                            ))}
                                                        </div>
                                                    </div>
                                                    <p className="text-xs text-themeText/80 italic mt-2">"{review.comment}"</p>
                                                </div>
                                                <div className="flex flex-wrap justify-end gap-2 mt-4 pt-2 border-t border-themeText/10">
                                                    {modStatus !== 'approved' && (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleModerateReview(review.id!, 'approved')}
                                                            className="flex items-center gap-1 text-xs bg-emerald-600 text-white font-bold px-2.5 py-1 rounded-lg hover:bg-emerald-700 transition-colors"
                                                        >
                                                            <Check size={13} />
                                                            <span>{language === 'he' ? 'אשר לפרסום' : 'Approve'}</span>
                                                        </button>
                                                    )}
                                                    {modStatus !== 'rejected' && (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleModerateReview(review.id!, 'rejected')}
                                                            className="flex items-center gap-1 text-xs bg-amber-600 text-white font-bold px-2.5 py-1 rounded-lg hover:bg-amber-700 transition-colors"
                                                        >
                                                            <X size={13} />
                                                            <span>{language === 'he' ? 'דחה' : 'Reject'}</span>
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={() => handleDeleteReview(review.id!)}
                                                        className="flex items-center gap-1.5 text-xs text-red-700 hover:text-red-800 font-bold hover:bg-red-500/10 px-2.5 py-1 rounded-lg transition-colors"
                                                    >
                                                        <Trash2 size={14} />
                                                        <span>{language === 'he' ? 'מחק חוות דעת' : 'Delete'}</span>
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            ) : (
                                <p className="text-sm text-themeText/55 italic py-4">{language === 'he' ? 'אין חוות דעת במערכת' : 'No reviews in system yet.'}</p>
                            )}
                        </div>
                    </div>
                </div>

                {/* Tab 5: Settings & Themes */}
                <div className="w-full shrink-0 snap-start snap-always px-1 space-y-8 text-start">
                    {/* E-Commerce vs Catalog Mode Toggle Card */}
                    <div className="bg-themeCardBg p-6 rounded-2xl shadow-sm border border-themeText/10">
                        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                            <div className="flex items-center gap-3">
                                <div className="p-2.5 bg-themePrimary/20 rounded-xl text-themePrimary">
                                    <ShoppingBag size={20} />
                                </div>
                                <div>
                                    <h3 className="text-sm font-bold text-themeText uppercase">
                                        {language === 'he' ? 'מצב תצוגה ומכירה' : 'Display & Sales Mode'}
                                    </h3>
                                    <p className="text-xs text-themeText/60 mt-0.5">
                                        {language === 'he' 
                                            ? 'בחירה בין הפעלת תצוגת מחירים ורכישה מלאה לבין מצב קטלוג הצעות מחיר בלבד' 
                                            : 'Choose between full pricing/checkout (E-Commerce) or quote requests only (Catalog)'}
                                    </p>
                                </div>
                            </div>
                            
                            <div className="flex items-center gap-3 self-end sm:self-auto">
                                <span className="text-xs font-bold text-themeText/70">
                                    הפעלת תצוגת מחירים ומכירה (E-Commerce Mode)
                                </span>
                                <button
                                    onClick={() => updateAppConfig({ ecommerce_mode: !appConfig.ecommerce_mode })}
                                    className={`w-14 h-8 flex items-center rounded-full p-1 transition-all duration-300 ${
                                        appConfig.ecommerce_mode ? 'bg-themePrimary justify-end' : 'bg-themeBg border border-themeText/20 justify-start'
                                    }`}
                                    role="switch"
                                    aria-checked={appConfig.ecommerce_mode}
                                    id="ecommerce-mode-toggle"
                                >
                                    <span className={`w-6 h-6 rounded-full shadow-md transition-all duration-300 ${
                                        appConfig.ecommerce_mode ? 'bg-themeHeaderBg' : 'bg-themeText/45'
                                    }`} />
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* Order and Delivery Settings Card */}
                    <div className="bg-themeCardBg p-6 rounded-2xl shadow-sm border border-themeText/10">
                        <div className="flex items-center gap-2 mb-6">
                            <div className="p-1.5 bg-themePrimary/20 rounded text-themePrimary"><Truck size={16} /></div>
                            <h3 className="text-sm font-bold text-themeText uppercase">{language === 'he' ? 'הגדרות הזמנה ומשלוח' : 'Order & Delivery Settings'}</h3>
                        </div>
                        
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-6">
                            <div className="flex flex-col">
                                <label className="text-[10px] text-themeText/60 font-bold mb-1">{t.minOrder}</label>
                                <div className="flex items-center gap-1">
                                    <span className="text-themeText/40">₪</span>
                                    <input
                                        type="number"
                                        value={appConfig.min_order_price}
                                        onChange={(e) => updateAppConfig({ min_order_price: Number(e.target.value) })}
                                        className="w-full border-b border-themeText/20 bg-transparent text-themeText text-lg font-bold pb-1 focus:outline-none focus:border-themePrimary"
                                    />
                                </div>
                            </div>
                            <div className="flex flex-col">
                                <label className="text-[10px] text-themeText/60 font-bold mb-1">
                                    {language === 'he' ? 'דמי משלוח בסיס (העמסה, פריקה וארגון קל)' : 'Base Delivery Fee'}
                                </label>
                                <div className="flex items-center gap-1">
                                    <span className="text-themeText/40">₪</span>
                                    <input
                                        type="number"
                                        value={appConfig.delivery_base_fee ?? 150}
                                        onChange={(e) => updateAppConfig({ delivery_base_fee: Number(e.target.value) })}
                                        className="w-full border-b border-themeText/20 bg-transparent text-themeText text-lg font-bold pb-1 focus:outline-none focus:border-themePrimary"
                                    />
                                </div>
                            </div>
                            <div className="flex flex-col">
                                <label className="text-[10px] text-themeText/60 font-bold mb-1">
                                    {language === 'he' ? 'מחיר לק"מ' : 'Price per KM'}
                                </label>
                                <div className="flex items-center gap-1">
                                    <span className="text-themeText/40">₪</span>
                                    <input
                                        type="number"
                                        step="0.5"
                                        value={appConfig.delivery_price_per_km ?? 4.5}
                                        onChange={(e) => updateAppConfig({ delivery_price_per_km: Number(e.target.value) })}
                                        className="w-full border-b border-themeText/20 bg-transparent text-themeText text-lg font-bold pb-1 focus:outline-none focus:border-themePrimary"
                                    />
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Coupons Management Card */}
                    <div className="bg-themeCardBg p-6 rounded-2xl shadow-sm border border-themeText/10">
                        <div className="flex items-center gap-2 mb-6">
                            <div className="p-1.5 bg-themePrimary/20 rounded text-themePrimary"><Tag size={16} /></div>
                            <h3 className="text-sm font-bold text-themeText uppercase">{t.coupons}</h3>
                        </div>
                        
                        <div className="flex flex-col lg:flex-row gap-4 mb-6 items-end border-b border-themeText/10 pb-6">
                            <div className="flex-1 w-full">
                                <label className="block text-xs font-bold text-themeText/60 mb-1">{t.couponCode}</label>
                                <input
                                    type="text"
                                    value={newCoupon.code}
                                    onChange={(e) => setNewCoupon({ ...newCoupon, code: e.target.value.toUpperCase() })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/20 text-themeText rounded-xl uppercase text-sm"
                                    placeholder="SALE2024"
                                />
                            </div>
                            <div className="flex-1 w-full">
                                <label className="block text-xs font-bold text-themeText/60 mb-1">{t.discountType}</label>
                                <select
                                    value={newCoupon.discount_type}
                                    onChange={(e) => setNewCoupon({ ...newCoupon, discount_type: e.target.value as 'percentage' | 'fixed' })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/20 text-themeText text-sm rounded-xl"
                                >
                                    <option value="percentage">{t.percentage}</option>
                                    <option value="fixed">{t.fixedAmount}</option>
                                </select>
                            </div>
                            <div className="flex-1 w-full">
                                <label className="block text-xs font-bold text-themeText/60 mb-1">{t.discountValue}</label>
                                <input
                                    type="number"
                                    value={newCoupon.discount_value}
                                    onChange={(e) => setNewCoupon({ ...newCoupon, discount_value: parseFloat(e.target.value) })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/20 text-themeText text-sm rounded-xl"
                                />
                            </div>
                            <div className="flex-1 w-full">
                                <label className="block text-xs font-bold text-themeText/60 mb-1">{t.usageLimit}</label>
                                <input
                                    type="number"
                                    value={newCoupon.usage_limit || ''}
                                    onChange={(e) => setNewCoupon({ ...newCoupon, usage_limit: e.target.value ? parseInt(e.target.value) : null })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/20 text-themeText text-sm rounded-xl"
                                    placeholder={t.unlimited}
                                />
                            </div>
                            <button
                                onClick={handleCreateCoupon}
                                className="bg-themePrimary text-themeHeaderBg font-bold px-6 py-2.5 rounded-xl hover:opacity-90 transition w-full lg:w-auto text-sm shrink-0"
                            >
                                {t.createCoupon}
                            </button>
                        </div>

                        <div>
                            <h4 className="text-xs font-bold text-themeText/40 uppercase mb-3">{t.activeCoupons}</h4>
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                                {coupons.map(coupon => (
                                    <div key={coupon.code} className="bg-themeBg/40 p-3 rounded-xl border border-themeText/10 flex justify-between items-center shadow-sm text-themeText">
                                        <div>
                                            <div className="flex items-center gap-2">
                                                <span className="block font-bold text-themeText">{coupon.code}</span>
                                                <span className="text-[10px] bg-themeBg px-1.5 rounded text-themeText/60 border border-themeText/10">
                                                    {coupon.discount_type === 'percentage' ? `${coupon.discount_value}%` : `₪${coupon.discount_value}`}
                                                </span>
                                            </div>
                                            <div className="flex items-center gap-1 text-xs text-themeText/40 mt-1">
                                                <Users size={12} />
                                                <span>{t.usage}: {coupon.usage_count || 0} / {coupon.usage_limit || '∞'}</span>
                                            </div>
                                        </div>
                                        <button
                                            onClick={() => handleDeleteCoupon(coupon.code)}
                                            className="text-themeText/40 hover:text-red-500 transition-colors"
                                        >
                                            <Trash2 size={16} />
                                        </button>
                                    </div>
                                ))}
                                {coupons.length === 0 && <p className="text-sm text-themeText/40 italic">No coupons yet.</p>}
                            </div>
                        </div>
                    </div>

                    {/* Story Details Card */}
                    <div className="bg-themeCardBg p-6 rounded-2xl shadow-sm border border-themeText/10">
                        <div className="flex items-center gap-2 mb-6">
                            <div className="p-1.5 bg-themePrimary/20 rounded text-themePrimary"><Award size={16} /></div>
                            <h3 className="text-sm font-bold text-themeText uppercase">{language === 'he' ? 'עריכת הסיפור שלנו' : 'Edit Our Story'}</h3>
                        </div>
                        
                        <div className="space-y-4">
                            <div>
                                <label className="block text-xs font-bold text-themeText/70 mb-1">{language === 'he' ? 'הסיפור שלנו בעברית' : 'Our Story (Hebrew)'}</label>
                                <textarea
                                    value={storyHe}
                                    onChange={(e) => setStoryHe(e.target.value)}
                                    className="w-full h-40 p-3 border border-themeText/20 bg-themeBg/20 text-themeText rounded-xl focus:outline-none focus:border-themePrimary text-sm"
                                    placeholder="כתוב את הסיפור בעברית..."
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-themeText/70 mb-1">{language === 'he' ? 'הסיפור שלנו באנגלית' : 'Our Story (English)'}</label>
                                <textarea
                                    value={storyEn}
                                    onChange={(e) => setStoryEn(e.target.value)}
                                    className="w-full h-40 p-3 border border-themeText/20 bg-themeBg/20 text-themeText rounded-xl focus:outline-none focus:border-themePrimary text-sm"
                                    placeholder="Write the story in English..."
                                />
                            </div>
                            <div className="flex justify-end pt-2">
                                <button
                                    onClick={async () => {
                                        setUploading(true);
                                        await updateAboutUs({ story_he: storyHe, story_en: storyEn });
                                        setUploading(false);
                                        setFeedback({
                                            isOpen: true,
                                            type: 'success',
                                            title: language === 'he' ? 'השמירה הצליחה' : 'Saved Successfully',
                                            message: language === 'he' ? 'הסיפור שלנו עודכן בהצלחה!' : 'Our story has been updated successfully!'
                                        });
                                    }}
                                    disabled={uploading}
                                    className="px-6 py-2.5 bg-themePrimary text-themeHeaderBg font-bold rounded-xl flex items-center gap-2 shadow-sm transition active:scale-[0.98] hover:opacity-90 text-sm"
                                >
                                    {uploading ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />}
                                    <span>{t.save}</span>
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* Kosher Certificate Section Card */}
                    <div className="bg-themeCardBg p-6 rounded-2xl shadow-sm border border-themeText/10 space-y-5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <div className="p-1.5 bg-themePrimary/20 rounded text-themePrimary"><Award size={16} /></div>
                                <h3 className="text-sm font-bold text-themeText uppercase">{t.kosherCert}</h3>
                            </div>
                            <span className={`px-3 py-1 rounded-full text-xs font-bold border ${
                                kosherEvaluation.status === 'valid'
                                    ? 'bg-emerald-500/10 text-emerald-700 border-emerald-500/25'
                                    : kosherEvaluation.status === 'expiring_soon'
                                        ? 'bg-amber-500/10 text-amber-800 border-amber-500/25'
                                        : 'bg-red-500/10 text-red-700 border-red-500/25'
                            }`}>
                                {formatKosherStatusLabel(kosherEvaluation, language)}
                            </span>
                        </div>
                        
                        <div className="flex flex-col sm:flex-row items-start gap-6">
                            <div className="w-32 h-32 bg-themeBg/30 rounded-lg overflow-hidden border border-themeText/10 flex items-center justify-center shrink-0">
                                {kosherCertUrl ? (
                                    kosherCertUrl.toLowerCase().includes('.pdf') || kosherCertUrl.includes('/raw/upload/') ? (
                                        <a href={kosherCertUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-bold text-themePrimary underline text-center px-2">
                                            PDF {language === 'he' ? 'צפה בתעודה' : 'View PDF'}
                                        </a>
                                    ) : (
                                        <img src={kosherCertUrl} alt="Kosher Certificate" className="w-full h-full object-contain" />
                                    )
                                ) : (
                                    <span className="text-themeText/50 text-xs italic">{language === 'he' ? 'אין תעודה' : 'No certificate'}</span>
                                )}
                            </div>
                            <div className="flex-1 w-full space-y-3">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div>
                                        <label className="block text-xs font-bold text-themeText/70 mb-1">
                                            {language === 'he' ? 'גוף נותן הכשרות' : 'Kosher Certifying Body'}
                                        </label>
                                        <input
                                            type="text"
                                            value={kosherDraftIssuer}
                                            onChange={(e) => setKosherDraftIssuer(e.target.value)}
                                            placeholder={language === 'he' ? 'לדוגמה: רבנות מקומית / בד"ץ' : 'e.g. Local Rabbinate'}
                                            className="w-full p-2 border border-themeText/20 bg-themeBg/30 text-themeText rounded-lg text-xs"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-themeText/70 mb-1">
                                            {language === 'he' ? 'תאריך תוקף התעודה' : 'Certificate Expiry Date'}
                                        </label>
                                        <input
                                            type="date"
                                            value={kosherDraftValidUntil}
                                            onChange={(e) => setKosherDraftValidUntil(e.target.value)}
                                            className="w-full p-2 border border-themeText/20 bg-themeBg/30 text-themeText rounded-lg text-xs"
                                        />
                                    </div>
                                </div>
                                <div className="flex flex-wrap items-center gap-3">
                                    <label className={`
                                        flex items-center justify-center gap-2 px-4 py-2.5 border-2 border-dashed border-themeText/20 rounded-xl cursor-pointer hover:border-themePrimary hover:text-themePrimary transition-colors text-themeText/70 font-bold text-xs bg-themeBg/30
                                        ${uploading ? 'opacity-50 cursor-not-allowed' : ''}
                                    `}>
                                        <Upload size={15} />
                                        <span>{uploading ? '...' : t.uploadKosher}</span>
                                        <input type="file" accept="image/*,application/pdf" onChange={handleKosherUpload} className="hidden" disabled={uploading} />
                                    </label>
                                    <button
                                        type="button"
                                        disabled={uploading}
                                        onClick={async () => {
                                            setUploading(true);
                                            try {
                                                await updateKosherMetadata({
                                                    documentUrl: kosherCertUrl,
                                                    issuer: kosherDraftIssuer.trim(),
                                                    validUntil: kosherDraftValidUntil || null,
                                                    verifiedAt: new Date().toISOString(),
                                                });
                                                setFeedback({
                                                    isOpen: true,
                                                    type: 'success',
                                                    title: language === 'he' ? 'נשמר' : 'Saved',
                                                    message: language === 'he' ? 'פרטי הכשרות ותאריך התוקף עודכנו.' : 'Kosher certificate metadata updated.',
                                                });
                                            } catch (err: unknown) {
                                                setFeedback({
                                                    isOpen: true,
                                                    type: 'error',
                                                    title: language === 'he' ? 'שגיאה' : 'Error',
                                                    message: getErrorMessage(err, 'Failed saving kosher metadata'),
                                                });
                                            } finally {
                                                setUploading(false);
                                            }
                                        }}
                                        className="px-4 py-2.5 bg-themePrimary text-themeHeaderBg rounded-xl font-bold text-xs flex items-center gap-1.5 hover:opacity-90"
                                    >
                                        <Save size={14} />
                                        <span>{language === 'he' ? 'שמור פרטי כשרות' : 'Save Kosher Metadata'}</span>
                                    </button>
                                    {kosherCertUrl && (
                                        <button
                                            type="button"
                                            onClick={() => updateKosherMetadata({ documentUrl: '', issuer: '', validUntil: null, verifiedAt: null })}
                                            className="text-xs text-red-600 hover:underline font-bold"
                                        >
                                            {language === 'he' ? 'הסר תעודה' : 'Remove'}
                                        </button>
                                    )}
                                </div>
                                {kosherDraftValidUntil && (
                                    <p className="text-[11px] text-themeText/65">
                                        {(() => {
                                            const preview = evaluateKosherStatus({
                                                documentUrl: kosherCertUrl,
                                                issuer: kosherDraftIssuer,
                                                validUntil: kosherDraftValidUntil,
                                            });
                                            return language === 'he'
                                                ? `תצוגה מקדימה לסטטוס: ${formatKosherStatusLabel(preview, 'he')}`
                                                : `Status preview: ${formatKosherStatusLabel(preview, 'en')}`;
                                        })()}
                                    </p>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Web Push Notifications on This Device */}
                    <div className="bg-themeCardBg p-6 rounded-2xl shadow-sm border border-themeText/10 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <div className="p-1.5 bg-themePrimary/20 rounded text-themePrimary">
                                    <Bell size={16} />
                                </div>
                                <h3 className="text-sm font-bold text-themeText">
                                    {language === 'he' ? 'התראות Push במכשיר זה' : 'Push Notifications on This Device'}
                                </h3>
                            </div>

                            <div className="flex items-center gap-2">
                                {(() => {
                                    const badgeMap: Record<typeof pushStatusMode, { labelHe: string; labelEn: string; cls: string }> = {
                                        on: {
                                            labelHe: 'פעיל במכשיר זה',
                                            labelEn: 'Active on this device',
                                            cls: 'bg-emerald-500/15 text-emerald-700 border-emerald-500/30',
                                        },
                                        off: {
                                            labelHe: 'כבוי במכשיר זה',
                                            labelEn: 'Off on this device',
                                            cls: 'bg-stone-500/15 text-themeText/80 border-themeText/20',
                                        },
                                        needs_install: {
                                            labelHe: 'נדרשת התקנה למסך הבית',
                                            labelEn: 'Add to Home Screen required',
                                            cls: 'bg-amber-500/15 text-amber-800 border-amber-500/30',
                                        },
                                        denied: {
                                            labelHe: 'חסום בהגדרות הדפדפן',
                                            labelEn: 'Blocked in browser',
                                            cls: 'bg-red-500/15 text-red-700 border-red-500/30',
                                        },
                                        unconfigured: {
                                            labelHe: 'לא מוגדר בשרת',
                                            labelEn: 'Not configured on server',
                                            cls: 'bg-amber-500/15 text-amber-800 border-amber-500/30',
                                        },
                                        unsupported: {
                                            labelHe: 'לא נתמך בדפדפן זה',
                                            labelEn: 'Not supported',
                                            cls: 'bg-stone-500/15 text-themeText/70 border-themeText/20',
                                        },
                                    };
                                    const badge = badgeMap[pushStatusMode];
                                    return (
                                        <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${badge.cls}`}>
                                            {language === 'he' ? badge.labelHe : badge.labelEn}
                                        </span>
                                    );
                                })()}
                                <button
                                    type="button"
                                    onClick={() => void loadPushStatus()}
                                    disabled={pushLoading}
                                    title={language === 'he' ? 'רענן סטטוס התראות' : 'Refresh push status'}
                                    className="p-1.5 rounded-lg border border-themeText/15 text-themeText/75 hover:text-themeText hover:bg-themeBg/50 disabled:opacity-50"
                                >
                                    <RefreshCw size={14} className={pushLoading ? 'animate-spin' : ''} />
                                </button>
                            </div>
                        </div>

                        <p className="text-xs text-themeText/75 leading-relaxed">
                            {language === 'he'
                                ? 'קבלו התראת Push מיידית לנייד או למחשב בכל פעם שלקוח שולח בקשה חדשה להצעת מחיר — גם כשהאתר סגור.'
                                : 'Receive instant Push alerts on mobile or desktop whenever a customer submits a new quote request — even when the site is closed.'}
                        </p>

                        {pushStatusMode === 'needs_install' && (
                            <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-themeText space-y-2">
                                <div className="font-bold flex items-center gap-1.5 text-amber-900">
                                    <Smartphone size={15} />
                                    <span>
                                        {language === 'he'
                                            ? 'התראות באייפון/אייפד (iOS 16.4+) דורשות הוספה למסך הבית:'
                                            : 'iOS 16.4+ requires installing to Home Screen first:'}
                                    </span>
                                </div>
                                <ol className="list-decimal list-inside space-y-1 text-themeText/85 leading-relaxed">
                                    <li>{language === 'he' ? 'פתחו את האתר בדפדפן Safari.' : 'Open this site in Safari.'}</li>
                                    <li>{language === 'he' ? 'לחצו על כפתור השיתוף (הריבוע עם החץ למעלה) בתחתית המסך.' : 'Tap the Share button at the bottom of Safari.'}</li>
                                    <li>{language === 'he' ? 'בחרו "הוסף למסך הבית" (Add to Home Screen) ואשרו.' : 'Choose "Add to Home Screen" and confirm.'}</li>
                                    <li>{language === 'he' ? 'פתחו את האפליקציה מהאייקון שנוסף למסך הבית, התחברו מחדש לממשק הניהול וחזרו לכאן כדי להפעיל התראות.' : 'Open the app from your Home Screen icon, log back into Admin, and return here to enable notifications.'}</li>
                                </ol>
                            </div>
                        )}

                        {pushStatusMode === 'unsupported' && (
                            <div className="p-3.5 rounded-xl bg-themeBg/60 border border-themeText/15 text-xs text-themeText/80">
                                {language === 'he'
                                    ? 'הדפדפן הנוכחי אינו תומך בהתראות Web Push. מומלץ להשתמש ב-Chrome, Edge, Firefox או Safari (ממסך הבית ב-iOS 16.4+).'
                                    : 'This browser does not support Web Push notifications. Please use Chrome, Edge, Firefox, or Safari (from Home Screen on iOS 16.4+).'}
                            </div>
                        )}

                        {pushStatusMode === 'unconfigured' && (
                            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-themeText/85">
                                {language === 'he'
                                    ? 'מפתחות VAPID טרם הוגדרו במשתני הסביבה של השרת. לאחר הגדרתם ניתן יהיה להפעיל התראות ממסך זה.'
                                    : 'VAPID keys are not configured on the server yet. Once configured, you can enable notifications here.'}
                            </div>
                        )}

                        {pushStatusMode === 'denied' && (
                            <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-800 space-y-1">
                                <p className="font-bold">
                                    {language === 'he'
                                        ? 'הרשאת ההתראות חסומה כרגע בדפדפן או במכשיר.'
                                        : 'Notification permission is currently blocked in your browser or OS.'}
                                </p>
                                <p className="text-themeText/80">
                                    {language === 'he'
                                        ? 'כדי להפעיל מחדש: היכנסו להגדרות האתר בדפדפן (או הגדרות המכשיר -> התראות -> איילה פשוט טעים), אפשרו התראות ורעננו את העמוד.'
                                        : 'To re-enable: open site settings in your browser (or OS Settings -> Notifications), allow notifications for this app, and refresh.'}
                                </p>
                            </div>
                        )}

                        {(pushStatusMode === 'off' || pushStatusMode === 'on') && (
                            <div className="flex flex-wrap items-end gap-3">
                                {pushStatusMode === 'off' && (
                                    <div className="flex-1 min-w-[180px] max-w-xs">
                                        <label className="block text-[11px] font-bold text-themeText/75 mb-1">
                                            {language === 'he' ? 'שם לזיהוי המכשיר (אופציונלי)' : 'Device label (optional)'}
                                        </label>
                                        <input
                                            type="text"
                                            value={pushDeviceLabel}
                                            onChange={(e) => setPushDeviceLabel(e.target.value)}
                                            placeholder={language === 'he' ? 'למשל: אייפון של איילה' : 'e.g. Ayala iPhone'}
                                            className="w-full p-2 border border-themeText/20 bg-themeBg/30 rounded-lg text-xs text-themeText"
                                        />
                                    </div>
                                )}

                                {pushStatusMode === 'off' ? (
                                    <button
                                        type="button"
                                        onClick={() => void handleEnablePush()}
                                        disabled={pushBusy}
                                        className="px-4 py-2.5 bg-themePrimary text-themeHeaderBg rounded-xl font-bold text-xs flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50"
                                    >
                                        {pushBusy ? <Loader2 size={14} className="animate-spin" /> : <Bell size={14} />}
                                        <span>{language === 'he' ? 'הפעל התראות במכשיר זה' : 'Enable Notifications on This Device'}</span>
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => void handleDisablePush()}
                                        disabled={pushBusy}
                                        className="px-4 py-2.5 bg-themeBg border border-themeText/20 text-themeText rounded-xl font-bold text-xs flex items-center gap-1.5 hover:bg-red-500/10 hover:text-red-700 hover:border-red-500/30 disabled:opacity-50"
                                    >
                                        {pushBusy ? <Loader2 size={14} className="animate-spin" /> : <BellOff size={14} />}
                                        <span>{language === 'he' ? 'כבה התראות במכשיר זה' : 'Disable on This Device'}</span>
                                    </button>
                                )}

                                {(pushStatusMode === 'on' || pushDevices.some((d) => d.active)) && (
                                    <button
                                        type="button"
                                        onClick={() => void handleSendTestPush()}
                                        disabled={pushTesting}
                                        className="px-4 py-2.5 bg-themeHeaderBg text-themeHeaderTxt rounded-xl font-bold text-xs flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50"
                                    >
                                        {pushTesting ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                                        <span>{language === 'he' ? 'שלח התראת בדיקה' : 'Send Test Notification'}</span>
                                    </button>
                                )}
                            </div>
                        )}

                        {pushStatusMode !== 'on' && pushStatusMode !== 'off' && pushConfigured && pushDevices.some((d) => d.active) && (
                            <div>
                                <button
                                    type="button"
                                    onClick={() => void handleSendTestPush()}
                                    disabled={pushTesting}
                                    className="px-4 py-2 bg-themeHeaderBg text-themeHeaderTxt rounded-xl font-bold text-xs flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50"
                                >
                                    {pushTesting ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                                    <span>{language === 'he' ? 'שלח התראת בדיקה למכשירים הרשומים' : 'Send Test to Registered Devices'}</span>
                                </button>
                            </div>
                        )}

                        {pushNotice && (
                            <div
                                className={`p-3 rounded-xl text-xs font-medium border ${
                                    pushNotice.type === 'success'
                                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800'
                                        : pushNotice.type === 'error'
                                        ? 'bg-red-500/10 border-red-500/30 text-red-700'
                                        : 'bg-themeBg/60 border-themeText/15 text-themeText/85'
                                }`}
                            >
                                {pushNotice.text}
                            </div>
                        )}

                        {pushDevices.length > 0 && (
                            <div className="pt-2 border-t border-themeText/10 space-y-2">
                                <div className="text-xs font-bold text-themeText/80">
                                    {language === 'he'
                                        ? `מכשירים רשומים להתראות (${pushDevices.length})`
                                        : `Registered Push Devices (${pushDevices.length})`}
                                </div>
                                <div className="space-y-2">
                                    {pushDevices.map((device) => {
                                        const isCurrent = Boolean(currentPushEndpoint && device.endpoint === currentPushEndpoint);
                                        const formattedLastSent = device.last_sent_at
                                            ? new Date(device.last_sent_at).toLocaleString('he-IL', {
                                                  dateStyle: 'short',
                                                  timeStyle: 'short',
                                              })
                                            : null;
                                        return (
                                            <div
                                                key={device.id}
                                                className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-themeBg/40 border border-themeText/10 text-xs"
                                            >
                                                <div className="min-w-0 flex-1 space-y-0.5">
                                                    <div className="flex flex-wrap items-center gap-1.5 font-bold text-themeText">
                                                        <Smartphone size={13} className="text-themePrimary shrink-0" />
                                                        <span className="truncate">
                                                            {device.device_label || device.user_agent || (language === 'he' ? 'מכשיר ללא שם' : 'Unnamed device')}
                                                        </span>
                                                        {isCurrent && (
                                                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-themePrimary/20 text-themeText border border-themePrimary/40">
                                                                {language === 'he' ? 'מכשיר זה' : 'This device'}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="text-[11px] text-themeText/65 flex flex-wrap gap-x-3 gap-y-0.5">
                                                        <span>
                                                            {formattedLastSent
                                                                ? language === 'he'
                                                                    ? `התראה אחרונה: ${formattedLastSent}`
                                                                    : `Last sent: ${formattedLastSent}`
                                                                : language === 'he'
                                                                ? 'טרם נשלחו התראות'
                                                                : 'No alerts sent yet'}
                                                        </span>
                                                        {device.failure_count > 0 && (
                                                            <span className="text-amber-700">
                                                                {language === 'he'
                                                                    ? `שגיאות שליחה: ${device.failure_count}`
                                                                    : `Failures: ${device.failure_count}`}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>

                                                <button
                                                    type="button"
                                                    onClick={() => void handleRemovePushDevice(device)}
                                                    disabled={pushRemovingId === device.id}
                                                    className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-red-600 hover:bg-red-500/10 border border-red-500/20 flex items-center gap-1 disabled:opacity-50 shrink-0"
                                                >
                                                    {pushRemovingId === device.id ? (
                                                        <Loader2 size={12} className="animate-spin" />
                                                    ) : (
                                                        <Trash2 size={12} />
                                                    )}
                                                    <span>{language === 'he' ? 'הסר' : 'Remove'}</span>
                                                </button>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Practical Info, Lead Time, Blocked Dates & Notification Email */}
                    <div className="bg-themeCardBg p-6 rounded-2xl shadow-sm border border-themeText/10 space-y-5">
                        <div className="flex items-center gap-2">
                            <div className="p-1.5 bg-themePrimary/20 rounded text-themePrimary"><Clock size={16} /></div>
                            <h3 className="text-sm font-bold text-themeText uppercase">
                                {language === 'he' ? 'פרטים מעשיים, התראות מייל ומועדים חסומים' : 'Practical Info, Alerts & Scheduling Rules'}
                            </h3>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                            <div>
                                <label className="block font-bold text-themeText/75 mb-1">{language === 'he' ? 'טלפון תצוגה' : 'Display Phone'}</label>
                                <input
                                    type="text"
                                    value={practicalDraft.phoneDisplay}
                                    onChange={(e) => setPracticalDraft({ ...practicalDraft, phoneDisplay: e.target.value })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/30 rounded-lg text-themeText"
                                    dir="ltr"
                                />
                            </div>
                            <div>
                                <label className="block font-bold text-themeText/75 mb-1">{language === 'he' ? 'מספר וואטסאפ לעסק (למשל 972547474764)' : 'WhatsApp Number (digits)'}</label>
                                <input
                                    type="text"
                                    value={practicalDraft.whatsappDigits}
                                    onChange={(e) => setPracticalDraft({ ...practicalDraft, whatsappDigits: e.target.value })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/30 rounded-lg text-themeText"
                                    dir="ltr"
                                />
                            </div>
                            <div>
                                <label className="block font-bold text-themeText/75 mb-1">{language === 'he' ? 'מייל לקבלת התראות הזמנות (פנימי)' : 'Order Alert Email (Private)'}</label>
                                <input
                                    type="email"
                                    value={practicalDraft.notificationEmail || ''}
                                    onChange={(e) => setPracticalDraft({ ...practicalDraft, notificationEmail: e.target.value })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/30 rounded-lg text-themeText"
                                    dir="ltr"
                                />
                            </div>
                            <div>
                                <label className="block font-bold text-themeText/75 mb-1">{language === 'he' ? 'מייל פומבי להצגה ללקוחות (רשות)' : 'Public Contact Email (Optional)'}</label>
                                <input
                                    type="email"
                                    value={practicalDraft.contactEmail || ''}
                                    onChange={(e) => setPracticalDraft({ ...practicalDraft, contactEmail: e.target.value })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/30 rounded-lg text-themeText"
                                    dir="ltr"
                                />
                            </div>
                            <div>
                                <label className="block font-bold text-themeText/75 mb-1">{language === 'he' ? 'זמן התראה מינימלי להזמנה (בשעות)' : 'Lead Time (Hours)'}</label>
                                <input
                                    type="number"
                                    min={0}
                                    max={720}
                                    value={appConfig.lead_time_hours ?? 48}
                                    onChange={(e) => updateAppConfig({ lead_time_hours: Math.max(0, Number(e.target.value) || 0) })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/30 rounded-lg text-themeText"
                                />
                            </div>
                            <div>
                                <label className="block font-bold text-themeText/75 mb-1">{language === 'he' ? 'מרחק משלוח מקסימלי (ק"מ, ריק = ללא הגבלה)' : 'Max Delivery Distance (km, blank = unlimited)'}</label>
                                <input
                                    type="number"
                                    min={1}
                                    value={practicalDraft.maxDeliveryDistanceKm ?? ''}
                                    onChange={(e) => setPracticalDraft({ ...practicalDraft, maxDeliveryDistanceKm: e.target.value ? Number(e.target.value) : null })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/30 rounded-lg text-themeText"
                                />
                            </div>
                            <div>
                                <label className="block font-bold text-themeText/75 mb-1">{language === 'he' ? 'אזור איסוף (עברית)' : 'Pickup Area (Hebrew)'}</label>
                                <input
                                    type="text"
                                    value={practicalDraft.pickupAreaHe}
                                    onChange={(e) => setPracticalDraft({ ...practicalDraft, pickupAreaHe: e.target.value })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/30 rounded-lg text-themeText"
                                />
                            </div>
                            <div>
                                <label className="block font-bold text-themeText/75 mb-1">{language === 'he' ? 'אזור איסוף (אנגלית)' : 'Pickup Area (English)'}</label>
                                <input
                                    type="text"
                                    value={practicalDraft.pickupAreaEn}
                                    onChange={(e) => setPracticalDraft({ ...practicalDraft, pickupAreaEn: e.target.value })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/30 rounded-lg text-themeText"
                                />
                            </div>
                            <div>
                                <label className="block font-bold text-themeText/75 mb-1">{language === 'he' ? 'אזורי משלוח (עברית)' : 'Service Area (Hebrew)'}</label>
                                <input
                                    type="text"
                                    value={practicalDraft.serviceAreaHe}
                                    onChange={(e) => setPracticalDraft({ ...practicalDraft, serviceAreaHe: e.target.value })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/30 rounded-lg text-themeText"
                                />
                            </div>
                            <div className="sm:col-span-2 lg:col-span-3">
                                <label className="block font-bold text-themeText/75 mb-1">
                                    {language === 'he' ? 'תאריכים חסומים (YYYY-MM-DD מופרד בפסיקים)' : 'Blocked Dates (YYYY-MM-DD, comma separated)'}
                                </label>
                                <input
                                    type="text"
                                    value={blockedDatesInput}
                                    onChange={(e) => setBlockedDatesInput(e.target.value)}
                                    placeholder="2026-12-25, 2026-12-26"
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/30 rounded-lg text-themeText"
                                    dir="ltr"
                                />
                            </div>
                            <div>
                                <label className="block font-bold text-themeText/75 mb-1">{language === 'he' ? 'שעות פעילות (עברית)' : 'Business Hours (Hebrew)'}</label>
                                <input
                                    type="text"
                                    value={practicalDraft.businessHoursHe || ''}
                                    onChange={(e) => setPracticalDraft({ ...practicalDraft, businessHoursHe: e.target.value })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/30 rounded-lg text-themeText"
                                />
                            </div>
                            <div>
                                <label className="block font-bold text-themeText/75 mb-1">{language === 'he' ? 'שעות פעילות (אנגלית)' : 'Business Hours (English)'}</label>
                                <input
                                    type="text"
                                    value={practicalDraft.businessHoursEn || ''}
                                    onChange={(e) => setPracticalDraft({ ...practicalDraft, businessHoursEn: e.target.value })}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeBg/30 rounded-lg text-themeText"
                                />
                            </div>
                        </div>

                        <div className="flex justify-end">
                            <button
                                type="button"
                                disabled={uploading}
                                onClick={async () => {
                                    setUploading(true);
                                    try {
                                        const parsedBlocked = blockedDatesInput
                                            .split(',')
                                            .map((d) => d.trim())
                                            .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
                                        await updatePracticalInfo({
                                            ...practicalDraft,
                                            blockedDates: parsedBlocked,
                                        });
                                        setFeedback({
                                            isOpen: true,
                                            type: 'success',
                                            title: language === 'he' ? 'נשמר' : 'Saved',
                                            message: language === 'he' ? 'הפרטים המעשיים והגדרות הזמינות נשמרו.' : 'Practical info and scheduling rules updated.',
                                        });
                                    } catch (err: unknown) {
                                        setFeedback({
                                            isOpen: true,
                                            type: 'error',
                                            title: language === 'he' ? 'שגיאה' : 'Error',
                                            message: getErrorMessage(err, 'Failed saving practical info'),
                                        });
                                    } finally {
                                        setUploading(false);
                                    }
                                }}
                                className="px-5 py-2.5 bg-themePrimary text-themeHeaderBg rounded-xl font-bold text-xs flex items-center gap-1.5 hover:opacity-90"
                            >
                                <Save size={15} />
                                <span>{language === 'he' ? 'שמור פרטים מעשיים' : 'Save Practical Info'}</span>
                            </button>
                        </div>
                    </div>

                    {/* Event Packages Editor Card */}
                    <div className="bg-themeCardBg p-6 rounded-2xl shadow-sm border border-themeText/10 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <div className="p-1.5 bg-themePrimary/20 rounded text-themePrimary"><Package size={16} /></div>
                                <h3 className="text-sm font-bold text-themeText uppercase">{language === 'he' ? 'חבילות ואירועים לדוגמה' : 'Event Sample Packages'}</h3>
                            </div>
                            <button
                                type="button"
                                onClick={() => setPackagesDraft([
                                    ...packagesDraft,
                                    {
                                        id: `pkg-${Date.now()}`,
                                        name_he: language === 'he' ? 'חבילה חדשה' : 'New Package',
                                        name_en: 'New Package',
                                        description_he: '',
                                        description_en: '',
                                        recommended_guests_min: 15,
                                        recommended_guests_max: 25,
                                        event_type: 'basic',
                                        items: [],
                                        is_active: true,
                                    },
                                ])}
                                className="px-3 py-1.5 rounded-lg bg-themePrimary text-themeHeaderBg font-bold text-xs flex items-center gap-1"
                            >
                                <Plus size={14} />
                                <span>{language === 'he' ? 'הוסף חבילה' : 'Add Package'}</span>
                            </button>
                        </div>

                        {packagesDraft.length === 0 ? (
                            <p className="text-xs text-themeText/60">
                                {language === 'he'
                                    ? 'לא הוגדרו חבילות מותאמות — האתר מציג חבילות בסיס דינמיות ל-10, 20 ו-30 אורחים מתוך המנות הפעילות.'
                                    : 'No custom packages saved — public site generates 10/20/30-guest templates from active dishes.'}
                            </p>
                        ) : (
                            <div className="space-y-3">
                                {packagesDraft.map((pkg, idx) => (
                                    <div key={pkg.id} className="p-4 rounded-xl bg-themeBg/30 border border-themeText/10 space-y-3">
                                        <div className="flex justify-between items-center gap-2">
                                            <span className="text-xs font-bold">{pkg.name_he} ({pkg.recommended_guests_min}–{pkg.recommended_guests_max})</span>
                                            <button
                                                type="button"
                                                onClick={() => setPackagesDraft(packagesDraft.filter((_, i) => i !== idx))}
                                                className="text-xs text-red-600 font-bold hover:underline"
                                            >
                                                {language === 'he' ? 'הסר' : 'Remove'}
                                            </button>
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                                            <input
                                                type="text"
                                                value={pkg.name_he}
                                                onChange={(e) => {
                                                    const copy = [...packagesDraft];
                                                    copy[idx] = { ...pkg, name_he: e.target.value };
                                                    setPackagesDraft(copy);
                                                }}
                                                placeholder="שם בעברית"
                                                className="p-2 rounded border border-themeText/20 bg-themeCardBg"
                                            />
                                            <input
                                                type="text"
                                                value={pkg.name_en}
                                                onChange={(e) => {
                                                    const copy = [...packagesDraft];
                                                    copy[idx] = { ...pkg, name_en: e.target.value };
                                                    setPackagesDraft(copy);
                                                }}
                                                placeholder="English title"
                                                className="p-2 rounded border border-themeText/20 bg-themeCardBg"
                                            />
                                            <input
                                                type="number"
                                                min={1}
                                                value={pkg.recommended_guests_max}
                                                onChange={(e) => {
                                                    const guests = Math.max(1, Number(e.target.value) || 10);
                                                    const copy = [...packagesDraft];
                                                    copy[idx] = { ...pkg, recommended_guests_min: Math.max(1, guests - 5), recommended_guests_max: guests };
                                                    setPackagesDraft(copy);
                                                }}
                                                className="p-2 rounded border border-themeText/20 bg-themeCardBg"
                                            />
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                                            <input
                                                type="text"
                                                value={pkg.description_he}
                                                onChange={(e) => {
                                                    const copy = [...packagesDraft];
                                                    copy[idx] = { ...pkg, description_he: e.target.value };
                                                    setPackagesDraft(copy);
                                                }}
                                                placeholder="תיאור החבילה בעברית"
                                                className="p-2 rounded border border-themeText/20 bg-themeCardBg"
                                            />
                                            <input
                                                type="text"
                                                value={pkg.description_en}
                                                onChange={(e) => {
                                                    const copy = [...packagesDraft];
                                                    copy[idx] = { ...pkg, description_en: e.target.value };
                                                    setPackagesDraft(copy);
                                                }}
                                                placeholder="Package description (EN)"
                                                className="p-2 rounded border border-themeText/20 bg-themeCardBg"
                                                dir="ltr"
                                            />
                                        </div>
                                        <div className="flex flex-wrap gap-1.5 pt-1">
                                            {(menuItems || []).filter((m) => m.availability_status !== false && m.category !== 'Extras').slice(0, 18).map((dish) => {
                                                const existing = pkg.items.find((pi) => pi.menu_item_id === dish.id);
                                                return (
                                                    <button
                                                        key={dish.id}
                                                        type="button"
                                                        onClick={() => {
                                                            const copy = [...packagesDraft];
                                                            const nextItems = existing
                                                                ? pkg.items.filter((pi) => pi.menu_item_id !== dish.id)
                                                                : [...pkg.items, { menu_item_id: dish.id, quantity: 1 }];
                                                            copy[idx] = { ...pkg, items: nextItems };
                                                            setPackagesDraft(copy);
                                                        }}
                                                        className={`px-2 py-1 rounded text-[11px] border transition ${
                                                            existing
                                                                ? 'bg-themePrimary text-themeHeaderBg border-themePrimary font-bold'
                                                                : 'bg-themeCardBg text-themeText/75 border-themeText/15'
                                                        }`}
                                                    >
                                                        {language === 'he' ? dish.name : (dish.name_en || dish.name)}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {(packagesDraft.length > 0 || packages.length > 0) && (
                            <div className="flex justify-end">
                                <button
                                    type="button"
                                    onClick={async () => {
                                        await updatePackages(packagesDraft);
                                        setFeedback({
                                            isOpen: true,
                                            type: 'success',
                                            title: language === 'he' ? 'נשמר' : 'Saved',
                                            message: language === 'he' ? 'חבילות האירוח נשמרו.' : 'Packages saved.',
                                        });
                                    }}
                                    className="px-4 py-2 bg-themePrimary text-themeHeaderBg rounded-xl font-bold text-xs flex items-center gap-1.5"
                                >
                                    <Save size={14} />
                                    <span>{language === 'he' ? 'שמור חבילות' : 'Save Packages'}</span>
                                </button>
                            </div>
                        )}
                    </div>

                    {/* Aggregate Funnel Telemetry Card (30 Days, Non-PII) */}
                    <div className="bg-themeCardBg p-6 rounded-2xl shadow-sm border border-themeText/10 space-y-3">
                        <div className="flex items-center gap-2">
                            <div className="p-1.5 bg-themePrimary/20 rounded text-themePrimary"><BarChart3 size={16} /></div>
                            <h3 className="text-sm font-bold text-themeText uppercase">
                                {language === 'he' ? 'סיכום פעילות אתר (30 ימים, אנונימי)' : 'Anonymous 30-Day Funnel Telemetry'}
                            </h3>
                        </div>
                        {telemetrySummary.length === 0 ? (
                            <p className="text-xs text-themeText/60">{language === 'he' ? 'אין עדיין אירועי מדידה מתועדים.' : 'No telemetry events recorded yet.'}</p>
                        ) : (
                            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
                                {telemetrySummary.map((row) => (
                                    <div key={row.event_name} className="p-3 rounded-xl bg-themeBg/40 border border-themeText/10">
                                        <div className="text-lg font-bold text-themeText">{row.count}</div>
                                        <div className="text-[11px] font-mono text-themeText/70 break-all">{row.event_name}</div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Theme Settings Customizer Card */}
                    <div className="bg-themeCardBg p-6 rounded-2xl shadow-sm border border-themeText/10">
                        <div className="flex items-center gap-2 mb-6">
                            <div className="p-1.5 bg-themePrimary/20 rounded text-themePrimary"><Palette size={16} /></div>
                            <h3 className="text-sm font-bold text-themeText uppercase">{t.themeSettings}</h3>
                        </div>
                        
                        <div className="space-y-6">
                            <div>
                                <h4 className="text-themeText font-bold mb-3 flex items-center gap-2 text-sm"><span className="w-2 h-6 bg-themePrimary rounded-sm"></span>{language === 'he' ? 'ערכות נושא מוכנות' : 'Theme Presets'}</h4>
                                <div className="flex flex-wrap gap-3">
                                    <button onClick={() => applyThemePreset('classic')} className="px-4 py-2.5 bg-zinc-900 text-white rounded-xl hover:bg-zinc-800 transition-all shadow-sm font-bold text-xs">
                                        {language === 'he' ? 'קלאסי (זהב ושחור)' : 'Classic (Gold & Dark)'}
                                    </button>
                                    <button onClick={() => applyThemePreset('olive')} className="px-4 py-2.5 bg-emerald-800 text-white rounded-xl hover:bg-emerald-700 transition-all shadow-sm font-bold text-xs">
                                        {language === 'he' ? 'ירוק זית וקרם' : 'Olive Green & Cream'}
                                    </button>
                                    <button onClick={() => applyThemePreset('midnight')} className="px-4 py-2.5 bg-zinc-950 text-yellow-500 rounded-xl hover:bg-zinc-900 border border-yellow-500/20 transition-all shadow-sm font-bold text-xs">
                                        {language === 'he' ? 'לילה יוקרתי (Midnight)' : 'Midnight Luxury (Dark)'}
                                    </button>
                                    <button onClick={() => applyThemePreset('rosegold')} className="px-4 py-2.5 bg-[#e0a899] text-stone-900 rounded-xl hover:bg-[#d59a8c] transition-all shadow-sm font-bold text-xs">
                                        {language === 'he' ? 'רוז גולד (Modern Romance)' : 'Rose Gold (Modern)'}
                                    </button>
                                    <button onClick={() => applyThemePreset('forest')} className="px-4 py-2.5 bg-[#1e2e28] text-amber-500 rounded-xl hover:bg-[#16221d] transition-all shadow-sm font-bold text-xs">
                                        {language === 'he' ? 'יער ואדמה (Forest)' : 'Forest Ochre (Organic)'}
                                    </button>
                                    <button onClick={() => applyThemePreset('burgundy')} className="px-4 py-2.5 bg-[#3d1620] text-[#d4af37] rounded-xl hover:bg-[#2d1017] transition-all shadow-sm font-bold text-xs">
                                        {language === 'he' ? 'מלכותי בורגונדי (Burgundy)' : 'Royal Burgundy (Premium)'}
                                    </button>
                                    <button onClick={() => applyThemePreset('ocean')} className="px-4 py-2.5 bg-[#0f172a] text-teal-400 rounded-xl hover:bg-[#0c1222] transition-all shadow-sm font-bold text-xs">
                                        {language === 'he' ? 'אוקיינוס וטורקיז (Ocean)' : 'Ocean Slate (Coastal)'}
                                    </button>
                                </div>
                            </div>

                            <div className="border-t border-themeText/10 pt-6">
                                <h4 className="text-themeText font-bold mb-3 flex items-center gap-2 text-sm"><span className="w-2 h-6 bg-themePrimary rounded-sm"></span>{language === 'he' ? 'התאמת צבעים אישית' : 'Custom Theme Colors'}</h4>
                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                                    {([
                                        { key: 'bg_color', label: language === 'he' ? 'צבע רקע כללי' : 'General Background' },
                                        { key: 'text_color', label: language === 'he' ? 'צבע טקסט כללי' : 'General Text Color' },
                                        { key: 'primary_color', label: language === 'he' ? 'צבע ראשי (כפתורים וזהב)' : 'Primary Theme Color' },
                                        { key: 'secondary_color', label: language === 'he' ? 'צבע משני' : 'Secondary Theme Color' },
                                        { key: 'header_bg_color', label: language === 'he' ? 'רקע תפריט עליון' : 'Header Background' },
                                        { key: 'header_text_color', label: language === 'he' ? 'טקסט תפריט עליון' : 'Header Text Color' },
                                        { key: 'hero_bg_color', label: language === 'he' ? 'רקע אזור הירו (פתיחה)' : 'Hero Background' },
                                        { key: 'card_bg_color', label: language === 'he' ? 'רקע כרטיס מנה' : 'Dish Card Background' },
                                        { key: 'card_text_color', label: language === 'he' ? 'טקסט כרטיס מנה' : 'Dish Card Text Color' },
                                    ] as Array<{ key: keyof ThemeConfig; label: string }>).map(({ key, label }) => (
                                        <div key={key} className="flex items-center justify-between p-3 bg-themeBg/40 rounded-xl border border-themeText/10 shadow-sm">
                                            <span className="text-xs font-bold text-themeText/80">{label}</span>
                                            <input
                                                type="color"
                                                value={theme[key] || '#ffffff'}
                                                onChange={(e) => updateTheme({ [key]: e.target.value })}
                                                className="w-8 h-8 rounded cursor-pointer border border-themeText/20 bg-transparent"
                                            />
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Add Item Modal */}
            <AccessibleModal
                isOpen={isAddModalOpen}
                onClose={() => setIsAddModalOpen(false)}
                ariaLabel={t.createItemTitle}
                dir={language === 'he' ? 'rtl' : 'ltr'}
                showCloseButton={false}
                overlayClassName="z-50 bg-black/60 backdrop-blur-sm"
                contentClassName="bg-themeCardBg border border-themeText/10 w-full max-h-[85vh] h-auto md:max-w-lg rounded-2xl p-6 shadow-2xl text-start flex flex-col text-themeText"
            >
                        <div className="flex justify-between items-center mb-6 shrink-0">
                            <h2 className="text-2xl font-serif font-bold text-themeText">
                                {t.createItemTitle}
                            </h2>
                            <button onClick={() => setIsAddModalOpen(false)} aria-label={t.cancelBtn} className="text-themeText/70 hover:text-themeText bg-themeBg/50 hover:bg-themeBg p-2 rounded-full"><X size={20} /></button>
                        </div>
                        <div className="space-y-4 flex-1 overflow-y-auto">
                            {/* Image Upload */}
                            <div>
                                <label className="block text-sm font-bold text-themeText/80 mb-2">{t.image}</label>
                                <div className="flex items-center gap-4">
                                    <div className="relative w-20 h-20 bg-themeBg/50 rounded-lg overflow-hidden border border-themeText/15 shrink-0">
                                        {newItem.image_url && (newItem.image_url.startsWith('http') || newItem.image_url.startsWith('data:') || newItem.image_url.startsWith('blob:')) ? (
                                            <img 
                                                src={newItem.image_url} 
                                                alt="preview" 
                                                className="w-full h-full object-cover" 
                                                onError={(e) => {
                                                    (e.target as HTMLImageElement).style.display = 'none';
                                                }}
                                            />
                                        ) : (
                                            <div className="w-full h-full flex items-center justify-center text-themeText/30">
                                                <ImageIcon size={24} />
                                            </div>
                                        )}
                                        {uploading && (
                                            <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                                                <Loader2 className="animate-spin text-white" size={20} />
                                            </div>
                                        )}
                                    </div>
                                    <div className="flex-1">
                                        <label className={`
                                            flex items-center justify-center gap-2 w-full p-3 border-2 border-dashed border-themeText/20 rounded-lg cursor-pointer hover:border-themePrimary hover:text-themePrimary transition-colors text-themeText/60 font-bold text-sm bg-themeBg/50
                                            ${uploading ? 'opacity-50 cursor-not-allowed' : ''}
                                        `}>
                                            <Upload size={16} />
                                            <span>{uploading ? '...' : t.upload}</span>
                                            <input type="file" accept="image/*" onChange={(e) => handleFileUpload(e, false)} className="hidden" disabled={uploading} />
                                        </label>
                                        <p className="text-[10px] text-themeText/40 mt-1">{t.imageHint}</p>
                                    </div>
                                </div>
                            </div>

                            {/* Name */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{t.productName}</label>
                                    <input type="text" value={newItem.name} onChange={(e) => setNewItem({ ...newItem, name: e.target.value })} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none" />
                                </div>
                                <div>
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{language === 'he' ? 'שם באנגלית (למצב EN)' : 'English Name'}</label>
                                    <input type="text" value={newItem.name_en || ''} onChange={(e) => setNewItem({ ...newItem, name_en: e.target.value })} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none" dir="ltr" />
                                </div>
                            </div>

                            {/* Category & Unit Type Row */}
                            <div className="flex gap-4">
                                <div className="flex-1">
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{t.category}</label>
                                    <select 
                                        value={newItem.category} 
                                        onChange={(e) => {
                                            const cat = e.target.value as Category;
                                            let sMin = 10;
                                            let sMax = 10;
                                            if (cat === 'Salads') {
                                                sMin = 10; sMax = 10;
                                            } else if (cat === 'Main Courses') {
                                                sMin = 10; sMax = 15;
                                            }
                                            setNewItem({ ...newItem, category: cat, serves_min: sMin, serves_max: sMax });
                                        }} 
                                        className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none text-start bg-transparent"
                                    >
                                        {CATEGORY_OPTIONS.map(cat => (
                                            <option key={cat} value={cat}>{rootT.categories[cat] || cat}</option>
                                        ))}
                                    </select>
                                </div>
                                <div className="flex-1">
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{t.unitType}</label>
                                    <select value={newItem.unit_type} onChange={(e) => setNewItem({ ...newItem, unit_type: e.target.value as UnitType })} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none text-start bg-transparent">
                                        {UNIT_OPTIONS.map(u => (
                                            <option key={u} value={u}>{rootT[u] || u}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            {/* Price & Serves Row */}
                            <div className="flex gap-4">
                                <div className="flex-1">
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{t.price} (₪)</label>
                                    <input type="number" value={newItem.price} onChange={(e) => setNewItem({ ...newItem, price: Number(e.target.value) })} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none" />
                                </div>
                                <div className="flex-1">
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{t.servesMin}</label>
                                    <input type="number" value={newItem.serves_min} onChange={(e) => setNewItem({ ...newItem, serves_min: Number(e.target.value) })} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none" />
                                </div>
                                <div className="flex-1">
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{t.servesMax}</label>
                                    <input type="number" value={newItem.serves_max} onChange={(e) => setNewItem({ ...newItem, serves_max: Number(e.target.value) })} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none" />
                                </div>
                            </div>

                            {/* Description & Dietary Tags */}
                            <div>
                                <label className="block text-sm font-bold text-themeText/80 mb-1">{t.description}</label>
                                <textarea value={newItem.description} onChange={(e) => setNewItem({ ...newItem, description: e.target.value })} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none h-20 resize-none" />
                            </div>
                            <div>
                                <label className="block text-sm font-bold text-themeText/80 mb-1">{language === 'he' ? 'תיאור באנגלית' : 'Description (EN)'}</label>
                                <textarea value={newItem.description_en || ''} onChange={(e) => setNewItem({ ...newItem, description_en: e.target.value })} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none h-16 resize-none" dir="ltr" />
                            </div>
                            <div>
                                <span className="block text-sm font-bold text-themeText/80 mb-1">{language === 'he' ? 'תגיות תזונה' : 'Dietary Tags'}</span>
                                <div className="flex flex-wrap gap-2">
                                    {DIETARY_TAG_OPTIONS.map((tag) => {
                                        const checked = (newItem.dietary_tags || []).includes(tag.id);
                                        return (
                                            <label key={tag.id} className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg border border-themeText/20 bg-themeBg/40 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={checked}
                                                    onChange={(e) => {
                                                        const prev = newItem.dietary_tags || [];
                                                        setNewItem({
                                                            ...newItem,
                                                            dietary_tags: e.target.checked ? [...prev, tag.id] : prev.filter((x) => x !== tag.id),
                                                        });
                                                    }}
                                                />
                                                <span>{language === 'he' ? tag.labelHe : tag.labelEn}</span>
                                            </label>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* Premium Toggle */}
                            <div>
                                <label className="flex items-center gap-2 cursor-pointer p-2 border border-themeText/20 bg-themeBg/30 rounded-lg hover:bg-themeBg/60 w-full">
                                    <input type="checkbox" checked={newItem.is_premium} onChange={(e) => setNewItem({ ...newItem, is_premium: e.target.checked })} className="w-4 h-4 text-themePrimary rounded bg-transparent border-themeText/20 focus:ring-themePrimary" />
                                    <span className="font-bold text-sm text-themeText/80">{t.premium}</span>
                                </label>
                            </div>

                            {/* Tray Toggle */}
                            <div>
                                <label className="flex items-center gap-2 cursor-pointer p-2 border border-themeText/20 bg-themeBg/30 rounded-lg hover:bg-themeBg/60 w-full">
                                    <input type="checkbox" checked={newItem.is_tray || false} onChange={(e) => setNewItem({ ...newItem, is_tray: e.target.checked, units_per_tray: e.target.checked ? newItem.units_per_tray : null })} className="w-4 h-4 text-themePrimary rounded bg-transparent border-themeText/20 focus:ring-themePrimary" />
                                    <span className="font-bold text-sm text-themeText/80">{t.isTray}</span>
                                </label>
                            </div>
                            {/* Units Per Tray (conditional) */}
                            {newItem.is_tray && (
                                <div>
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{t.unitsPerTray}</label>
                                    <input type="number" min="1" value={newItem.units_per_tray ?? ''} onChange={(e) => setNewItem({ ...newItem, units_per_tray: e.target.value ? Number(e.target.value) : null })} placeholder={language === 'he' ? 'לדוגמה: 10' : 'e.g. 10'} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none" />
                                </div>
                            )}

                            {/* Modifications */}
                            <div>
                                <label className="block text-sm font-bold text-themeText/80 mb-1">{t.modifications}</label>
                                <textarea value={addMods} onChange={(e) => setAddMods(e.target.value)} placeholder={t.modsPlaceholder} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none h-24" />
                                <p className="text-[10px] text-themeText/45 mt-1">{t.modsHint}</p>
                            </div>
                        </div>
                        <div className="mt-8 flex gap-3 shrink-0">
                            <button onClick={handleAddSave} className="flex-1 bg-themePrimary text-themeHeaderBg font-bold py-3 rounded-lg hover:opacity-90 flex items-center justify-center gap-2 shadow-md">
                                <Plus size={18} />{t.create}
                            </button>
                            <button onClick={() => setIsAddModalOpen(false)} className="bg-themeBg text-themeText/70 font-bold py-3 px-6 rounded-lg hover:opacity-90 border border-themeText/15">
                                {t.cancelBtn}
                            </button>
                        </div>
            </AccessibleModal>

            <AccessibleModal
                isOpen={Boolean(editingItem)}
                onClose={() => setEditingItem(null)}
                ariaLabel={editingItem ? `${t.editItemTitle}: ${getLocalizedItem(editingItem, language).name}` : t.editItemTitle}
                dir={language === 'he' ? 'rtl' : 'ltr'}
                showCloseButton={false}
                overlayClassName="z-50 bg-black/60 backdrop-blur-sm"
                contentClassName="bg-themeCardBg border border-themeText/10 w-full max-h-[85vh] h-auto md:max-w-lg rounded-2xl p-6 shadow-2xl text-start flex flex-col text-themeText"
            >
                {editingItem && (
                    <>
                        <div className="flex justify-between items-center mb-6 shrink-0">
                            <h2 className="text-2xl font-serif font-bold text-themeText">
                                {t.editItemTitle}: {getLocalizedItem(editingItem, language).name}
                            </h2>
                            <button onClick={() => setEditingItem(null)} aria-label={t.cancelBtn} className="text-themeText/70 hover:text-themeText bg-themeBg/50 hover:bg-themeBg p-2 rounded-full"><X size={20} /></button>
                        </div>
                        <div className="space-y-4 flex-1 overflow-y-auto">
                            {/* Dish Name */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{t.dishName}</label>
                                    <input type="text" value={editName} onChange={(e) => setEditName(e.target.value)} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none" />
                                </div>
                                <div>
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{language === 'he' ? 'שם באנגלית' : 'Name (EN)'}</label>
                                    <input type="text" value={editNameEn} onChange={(e) => setEditNameEn(e.target.value)} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none" dir="ltr" />
                                </div>
                            </div>
                            
                            {/* Image Upload */}
                            <div>
                                <label className="block text-sm font-bold text-themeText/80 mb-2">{t.image}</label>
                                <div className="flex items-center gap-4">
                                    <div className="relative w-20 h-20 bg-themeBg/50 rounded-lg overflow-hidden border border-themeText/15 shrink-0">
                                        {editImageUrl && (editImageUrl.startsWith('http') || editImageUrl.startsWith('data:') || editImageUrl.startsWith('blob:')) ? (
                                            <img 
                                                src={editImageUrl} 
                                                alt="preview" 
                                                className="w-full h-full object-cover" 
                                                onError={(e) => {
                                                    (e.target as HTMLImageElement).style.display = 'none';
                                                }}
                                            />
                                        ) : (
                                            <div className="w-full h-full flex items-center justify-center text-themeText/30">
                                                <ImageIcon size={24} />
                                            </div>
                                        )}
                                        {uploading && (
                                            <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                                                <Loader2 className="animate-spin text-white" size={20} />
                                            </div>
                                        )}
                                    </div>
                                    <div className="flex-1">
                                        <label className={`
                                            flex items-center justify-center gap-2 w-full p-3 border-2 border-dashed border-themeText/20 rounded-lg cursor-pointer hover:border-themePrimary hover:text-themePrimary transition-colors text-themeText/60 font-bold text-sm bg-themeBg/50
                                            ${uploading ? 'opacity-50 cursor-not-allowed' : ''}
                                        `}>
                                            <Upload size={16} />
                                            <span>{uploading ? '...' : t.upload}</span>
                                            <input type="file" accept="image/*" onChange={(e) => handleFileUpload(e, true)} className="hidden" disabled={uploading} />
                                        </label>
                                        <p className="text-[10px] text-themeText/40 mt-1">{t.imageHint}</p>
                                    </div>
                                </div>
                            </div>

                            {/* Category & Unit Type Row */}
                            <div className="flex gap-4">
                                <div className="flex-1">
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{t.category}</label>
                                    <select 
                                        value={editCategory} 
                                        onChange={(e) => {
                                            const cat = e.target.value as Category;
                                            setEditCategory(cat);
                                            if (cat === 'Salads') {
                                                setEditServesMin(10);
                                                setEditServesMax(10);
                                            } else if (cat === 'Main Courses') {
                                                setEditServesMin(10);
                                                setEditServesMax(15);
                                            }
                                        }} 
                                        className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none text-start bg-transparent"
                                    >
                                        {CATEGORY_OPTIONS.map(cat => (
                                            <option key={cat} value={cat}>{rootT.categories[cat] || cat}</option>
                                        ))}
                                    </select>
                                </div>
                                <div className="flex-1">
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{t.unitType}</label>
                                    <select value={editUnitType} onChange={(e) => setEditUnitType(e.target.value as UnitType)} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none text-start bg-transparent">
                                        {UNIT_OPTIONS.map(u => (
                                            <option key={u} value={u}>{rootT[u] || u}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            {/* Price & Serves Row */}
                            <div className="flex gap-4">
                                <div className="flex-1">
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{t.price} (₪)</label>
                                    <input type="number" value={editPrice} onChange={(e) => setEditPrice(Number(e.target.value))} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none" />
                                </div>
                                <div className="flex-1">
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{t.servesMin}</label>
                                    <input type="number" value={editServesMin} onChange={(e) => setEditServesMin(Number(e.target.value))} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none" />
                                </div>
                                <div className="flex-1">
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{t.servesMax}</label>
                                    <input type="number" value={editServesMax} onChange={(e) => setEditServesMax(Number(e.target.value))} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none" />
                                </div>
                            </div>

                            {/* Description & Dietary Tags */}
                            <div>
                                <label className="block text-sm font-bold text-themeText/80 mb-1">{t.description}</label>
                                <textarea value={editDescription} onChange={(e) => setEditDescription(e.target.value)} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none h-20 resize-none" />
                            </div>
                            <div>
                                <label className="block text-sm font-bold text-themeText/80 mb-1">{language === 'he' ? 'תיאור באנגלית' : 'Description (EN)'}</label>
                                <textarea value={editDescriptionEn} onChange={(e) => setEditDescriptionEn(e.target.value)} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none h-16 resize-none" dir="ltr" />
                            </div>
                            <div>
                                <span className="block text-sm font-bold text-themeText/80 mb-1">{language === 'he' ? 'תגיות תזונה' : 'Dietary Tags'}</span>
                                <div className="flex flex-wrap gap-2">
                                    {DIETARY_TAG_OPTIONS.map((tag) => {
                                        const checked = editDietaryTags.includes(tag.id);
                                        return (
                                            <label key={tag.id} className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg border border-themeText/20 bg-themeBg/40 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={checked}
                                                    onChange={(e) => setEditDietaryTags(e.target.checked ? [...editDietaryTags, tag.id] : editDietaryTags.filter((x) => x !== tag.id))}
                                                />
                                                <span>{language === 'he' ? tag.labelHe : tag.labelEn}</span>
                                            </label>
                                        );
                                    })}
                                </div>
                            </div>

                            <div>
                                <label className="block text-sm font-bold text-themeText/80 mb-1">{t.status}</label>
                                <div className="flex items-center gap-4">
                                    <label className="flex items-center gap-2 cursor-pointer">
                                        <input type="radio" checked={editStatus} onChange={() => setEditStatus(true)} className="w-4 h-4 text-themePrimary" />
                                        <span>{t.inStock}</span>
                                    </label>
                                    <label className="flex items-center gap-2 cursor-pointer">
                                        <input type="radio" checked={!editStatus} onChange={() => setEditStatus(false)} className="w-4 h-4 text-red-500" />
                                        <span>{t.outOfStockLabel}</span>
                                    </label>
                                </div>
                            </div>

                            <div>
                                <label className="flex items-center gap-2 cursor-pointer p-2 border border-themeText/20 bg-themeBg/30 rounded-lg hover:bg-themeBg/60 w-full">
                                    <input type="checkbox" checked={editIsPremium} onChange={(e) => setEditIsPremium(e.target.checked)} className="w-4 h-4 text-themePrimary rounded bg-transparent border-themeText/20 focus:ring-themePrimary" />
                                    <span className="font-bold text-sm text-themeText/80">{t.premium}</span>
                                </label>
                            </div>

                            {/* Tray Checkbox */}
                            <div>
                                <label className="flex items-center gap-2 cursor-pointer p-2 border border-themeText/20 bg-themeBg/30 rounded-lg hover:bg-themeBg/60 w-full">
                                    <input type="checkbox" checked={editIsTray} onChange={(e) => { setEditIsTray(e.target.checked); if (!e.target.checked) setEditUnitsPerTray(null); }} className="w-4 h-4 text-themePrimary rounded bg-transparent border-themeText/20 focus:ring-themePrimary" />
                                    <span className="font-bold text-sm text-themeText/80">{t.isTray}</span>
                                </label>
                            </div>

                            {/* Units Per Tray */}
                            {editIsTray && (
                                <div>
                                    <label className="block text-sm font-bold text-themeText/80 mb-1">{t.unitsPerTray}</label>
                                    <input type="number" min="1" value={editUnitsPerTray ?? ''} onChange={(e) => setEditUnitsPerTray(e.target.value ? Number(e.target.value) : null)} placeholder={language === 'he' ? 'לדוגמה: 10' : 'e.g. 10'} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none" />
                                </div>
                            )}

                            <div>
                                <label className="block text-sm font-bold text-themeText/80 mb-1">{t.modifications}</label>
                                <textarea value={editMods} onChange={(e) => setEditMods(e.target.value)} placeholder={t.modsPlaceholder} className="w-full p-2 border border-themeText/20 bg-themeBg/50 text-themeText rounded focus:border-themePrimary outline-none h-24" />
                            </div>
                        </div>
                        <div className="mt-8 flex flex-col gap-3 shrink-0">
                            <div className="flex gap-3">
                                <button onClick={handleEditSave} className="flex-1 bg-themePrimary text-themeHeaderBg font-bold py-3 rounded-lg hover:opacity-90 flex items-center justify-center gap-2 shadow-md"><Save size={18} />{t.save}</button>
                                <button onClick={() => setEditingItem(null)} className="flex-1 bg-themeBg text-themeText/70 font-bold py-3 px-6 rounded-lg hover:opacity-90 border border-themeText/15">{t.cancelBtn}</button>
                            </div>
                            <button
                                onClick={handleDeleteItem}
                                className="w-full bg-red-500/10 text-red-500 font-bold py-3 rounded-lg hover:bg-red-500/20 flex items-center justify-center gap-2 mt-2 transition-colors"
                            >
                                <Trash2 size={18} />
                                {t.deleteItem}
                            </button>
                        </div>
                    </>
                )}
            </AccessibleModal>

            {/* Quote Edit & PDF Generation Modal */}
            <AccessibleModal
                isOpen={Boolean(quoteOrder)}
                onClose={() => setQuoteOrder(null)}
                ariaLabel={language === 'he' ? 'עריכת הצעת מחיר' : 'Edit Quote'}
                dir={language === 'he' ? 'rtl' : 'ltr'}
                showCloseButton={false}
                overlayClassName="z-[150] bg-stone-900/80 backdrop-blur-sm"
                contentClassName="bg-themeBg w-full max-w-xl max-h-[85vh] rounded-2xl md:rounded-3xl flex flex-col shadow-2xl overflow-hidden border border-themeText/10 text-themeText"
            >
                {quoteOrder && (
                    <>
                        {/* Header */}
                        <div className="p-6 bg-themeHeaderBg text-themeHeaderTxt flex items-center justify-between shadow-md z-10 shrink-0">
                            <div className="flex items-center gap-3">
                                <FileText className="text-themePrimary" />
                                <h3 className="text-xl font-serif font-bold tracking-wide">
                                    {language === 'he' ? 'עריכת הצעת מחיר' : 'Edit Quote'}
                                </h3>
                            </div>
                            <button onClick={() => setQuoteOrder(null)} aria-label={language === 'he' ? 'סגור' : 'Close'} className="hover:text-themePrimary text-themeHeaderTxt transition hover:rotate-90 duration-200">
                                <X />
                            </button>
                        </div>

                        {/* Content */}
                        <div className="flex-1 overflow-y-auto p-6 space-y-6 text-start">
                            {/* Items Edit Table */}
                            <div className="space-y-3">
                                <div className="flex items-center justify-between px-1">
                                    <h4 className="text-xs font-bold text-themeText/50 uppercase tracking-widest">
                                        {language === 'he' ? 'פריטים, כמויות ומחירים' : 'Items, Quantities & Prices'}
                                    </h4>
                                    <button
                                        type="button"
                                        onClick={() => setIsAddDishOpen(!isAddDishOpen)}
                                        className="text-xs font-bold text-themePrimary hover:underline flex items-center gap-1 bg-themePrimary/10 hover:bg-themePrimary/20 px-2.5 py-1 rounded-lg transition-colors"
                                    >
                                        <Plus size={14} />
                                        <span>{language === 'he' ? 'הוספת מנה מהתפריט' : 'Add Dish from Menu'}</span>
                                    </button>
                                </div>

                                {/* Add Dish Selection Box */}
                                {isAddDishOpen && (
                                    <div className="p-3 bg-themePrimary/5 border border-themePrimary/20 rounded-xl space-y-2 animate-fade-in shadow-inner">
                                        <div className="flex items-center justify-between mb-1">
                                            <span className="text-xs font-bold text-themePrimary">
                                                {language === 'he' ? 'בחירת מנה להוספה להצעת המחיר:' : 'Select a dish to add to quote:'}
                                            </span>
                                            <button onClick={() => setIsAddDishOpen(false)} className="text-themeText/50 hover:text-themeText">
                                                <X size={14} />
                                            </button>
                                        </div>
                                        <input
                                            type="text"
                                            value={addDishSearch}
                                            onChange={(e) => setAddDishSearch(e.target.value)}
                                            placeholder={language === 'he' ? 'חפש מנה לפי שם...' : 'Search dish by name...'}
                                            className="w-full p-2 text-xs border border-themeText/20 bg-themeBg text-themeText rounded-lg outline-none focus:border-themePrimary"
                                            autoFocus
                                        />
                                        <div className="max-h-48 overflow-y-auto divide-y divide-themeText/10 bg-themeCardBg rounded-lg border border-themeText/10">
                                            {menuItems
                                                .filter(dish => !addDishSearch || dish.name.includes(addDishSearch) || (dish.name_en && dish.name_en.toLowerCase().includes(addDishSearch.toLowerCase())))
                                                .slice(0, 20)
                                                .map(dish => (
                                                    <div
                                                        key={dish.id}
                                                        onClick={() => handleAddDishToQuote(dish)}
                                                        className="p-2 text-xs flex items-center justify-between hover:bg-themePrimary/15 cursor-pointer transition-colors"
                                                    >
                                                        <span className="font-bold text-themeText">{language === 'he' ? dish.name : (dish.name_en || dish.name)}</span>
                                                        <div className="flex items-center gap-2">
                                                            <span className="text-themeText/60 font-medium">₪{dish.price}</span>
                                                            <span className="px-2 py-0.5 bg-themePrimary text-themeHeaderBg font-bold text-[10px] rounded shadow-sm">
                                                                {language === 'he' ? '+ הוסף' : '+ Add'}
                                                            </span>
                                                        </div>
                                                    </div>
                                                ))}
                                        </div>
                                    </div>
                                )}

                                {/* Items List */}
                                <div className="space-y-3 max-h-[40vh] overflow-y-auto pr-1">
                                    {quoteItems.length === 0 ? (
                                        <div className="p-6 text-center text-xs text-themeText/40 border border-dashed border-themeText/20 rounded-xl">
                                            {language === 'he' ? 'אין מנות בהצעה זו. לחצי על "+ הוספת מנה מהתפריט" כדי להוסיף מנה.' : 'No dishes in this quote. Click "+ Add Dish from Menu" to add.'}
                                        </div>
                                    ) : (
                                        quoteItems.map((item, index) => (
                                            <div key={index} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 bg-themeCardBg border border-themeText/10 rounded-xl shadow-sm hover:border-themeText/20 transition-all">
                                                <div className="flex-1 min-w-0">
                                                    <div className="font-bold text-sm text-themeText">
                                                        {language === 'he' ? item.name : (item.name_en || item.name)}
                                                    </div>
                                                    {item.selected_modifications && item.selected_modifications.length > 0 && (
                                                        <div className="text-[11px] text-themeText/50 truncate">
                                                            ↳ {item.selected_modifications.join(', ')}
                                                        </div>
                                                    )}
                                                </div>

                                                <div className="flex items-center gap-2.5 shrink-0 justify-between sm:justify-end">
                                                    {/* Quantity Controls */}
                                                    <div className="flex flex-col items-center">
                                                        <span className="text-[9px] text-themeText/50">{language === 'he' ? 'כמות' : 'Qty'}</span>
                                                        <div className="flex items-center gap-1 bg-themeBg border border-themeText/15 rounded-lg p-0.5">
                                                            <button
                                                                type="button"
                                                                onClick={() => handleUpdateDishQuantity(index, -1)}
                                                                className="w-6 h-6 flex items-center justify-center text-themeText/70 hover:bg-themeText/10 rounded font-bold"
                                                                title="הפחת כמות"
                                                            >
                                                                <Minus size={12} />
                                                            </button>
                                                            <input
                                                                type="number"
                                                                min="1"
                                                                value={item.quantity}
                                                                onFocus={(e) => e.target.select()}
                                                                onChange={(e) => handleSetDishQuantity(index, Number(e.target.value))}
                                                                className="w-9 text-center text-xs font-bold bg-transparent border-none outline-none text-themeText"
                                                            />
                                                            <button
                                                                type="button"
                                                                onClick={() => handleUpdateDishQuantity(index, 1)}
                                                                className="w-6 h-6 flex items-center justify-center text-themeText/70 hover:bg-themeText/10 rounded font-bold"
                                                                title="הוסף כמות"
                                                            >
                                                                <Plus size={12} />
                                                            </button>
                                                        </div>
                                                    </div>

                                                    {/* Unit Price Input */}
                                                    <div className="flex flex-col text-end">
                                                        <span className="text-[9px] text-themeText/50">{language === 'he' ? 'מחיר יחידה (₪)' : 'Unit Price (₪)'}</span>
                                                        <input 
                                                            type="number"
                                                            min="0"
                                                            value={item.price}
                                                            onFocus={(e) => e.target.select()}
                                                            onChange={(e) => {
                                                                const newPrice = Number(e.target.value);
                                                                setQuoteItems(prev => {
                                                                    const copy = [...prev];
                                                                    copy[index].price = newPrice;
                                                                    return copy;
                                                                });
                                                            }}
                                                            className="w-20 p-1 border border-themeText/20 bg-themeBg text-themeText rounded-lg text-xs text-center outline-none focus:border-themePrimary font-bold"
                                                        />
                                                    </div>

                                                    {/* Total Item Price */}
                                                    <div className="flex flex-col text-end min-w-[55px]">
                                                        <span className="text-[9px] text-themeText/50">{language === 'he' ? 'סה"כ' : 'Total'}</span>
                                                        <span className="text-xs font-bold text-themeText">
                                                            ₪{(Number(item.price || 0) * Number(item.quantity || 1)).toFixed(0)}
                                                        </span>
                                                    </div>

                                                    {/* Delete Dish Button */}
                                                    <button
                                                        type="button"
                                                        onClick={() => handleRemoveDishFromQuote(index)}
                                                        className="p-1.5 text-themeText/40 hover:text-red-500 hover:bg-red-500/10 rounded-lg transition-colors mt-2 sm:mt-0"
                                                        title={language === 'he' ? 'הסר מנה מההצעה' : 'Remove dish'}
                                                    >
                                                        <Trash2 size={16} />
                                                    </button>
                                                </div>
                                            </div>
                                        ))
                                    )}
                                </div>
                            </div>

                            {/* Options and Discounts */}
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                                <div className="flex flex-col gap-1.5">
                                    <label className="text-[10px] text-themeText/50 font-bold px-1">
                                        {language === 'he' ? 'אחוז הנחה (%)' : 'Discount Percentage (%)'}
                                    </label>
                                    <input 
                                        type="number"
                                        min="0"
                                        max="100"
                                        value={quoteDiscountPercent}
                                        onFocus={(e) => e.target.select()}
                                        onChange={(e) => setQuoteDiscountPercent(Math.max(0, Math.min(100, Number(e.target.value))))}
                                        className="w-full p-2 border border-themeText/20 bg-themeCardBg text-themeText rounded-lg text-sm outline-none focus:border-themePrimary font-bold"
                                    />
                                </div>

                                <div className="flex flex-col gap-1.5">
                                    <label className="text-[10px] text-themeText/50 font-bold px-1">
                                        {language === 'he' ? 'דמי משלוח (₪)' : 'Delivery Fee (₪)'}
                                    </label>
                                    <input 
                                        type="number"
                                        min="0"
                                        value={quoteDeliveryFee}
                                        onFocus={(e) => e.target.select()}
                                        onChange={(e) => setQuoteDeliveryFee(Math.max(0, Number(e.target.value)))}
                                        className="w-full p-2 border border-themeText/20 bg-themeCardBg text-themeText rounded-lg text-sm outline-none focus:border-themePrimary font-bold"
                                    />
                                </div>

                                <div className="flex flex-col gap-1.5 justify-end pb-1">
                                    <label className="flex items-center gap-2 p-2 border border-themeText/15 rounded-lg cursor-pointer hover:bg-themeCardBg/50 transition-colors">
                                        <input 
                                            type="checkbox"
                                            checked={quoteWantsSetup}
                                            onChange={(e) => setQuoteWantsSetup(e.target.checked)}
                                            className="w-4 h-4 text-themePrimary accent-themePrimary"
                                        />
                                        <span className="text-xs font-bold text-themeText/80 font-sans">
                                            {language === 'he' ? 'סידור ופינוי (₪1,000)' : 'Setup & Cleanup (₪1,000)'}
                                        </span>
                                    </label>
                                </div>

                                <div className="flex flex-col gap-1.5 justify-end pb-1">
                                    <label className="flex items-center gap-2 p-2 border border-themeText/15 rounded-lg cursor-pointer hover:bg-themeCardBg/50 transition-colors">
                                        <input 
                                            type="checkbox"
                                            checked={quoteShowItemPrices}
                                            onChange={(e) => setQuoteShowItemPrices(e.target.checked)}
                                            className="w-4 h-4 text-themePrimary accent-themePrimary"
                                        />
                                        <span className="text-xs font-bold text-themeText/80 font-sans">
                                            {language === 'he' ? 'הצגת מחיר ליד כל פריט' : 'Show price next to each item'}
                                        </span>
                                    </label>
                                </div>
                            </div>

                            {/* Quote Notes Input */}
                            <div className="flex flex-col gap-1.5">
                                <label className="text-xs font-bold text-themeText/70 px-1 flex items-center gap-1.5">
                                    <MessageSquare size={14} className="text-themePrimary" />
                                    <span>{language === 'he' ? 'הערות ודגשים להצעת המחיר (גלוי ללקוח):' : 'Quote Notes & Remarks (Visible to customer):'}</span>
                                </label>
                                <textarea
                                    rows={2}
                                    value={quoteNotes}
                                    onChange={(e) => setQuoteNotes(e.target.value)}
                                    placeholder={language === 'he' ? 'הקליד/י הערות ודגשים להצעה (כגון: תנאי תשלום, ציוד מתכלה, שעות הגשה וכדומה)...' : 'Type special notes or terms for this quote...'}
                                    className="w-full p-2.5 border border-themeText/20 bg-themeCardBg text-themeText rounded-xl text-xs outline-none focus:border-themePrimary font-sans leading-relaxed resize-y min-h-[60px]"
                                />
                            </div>

                            {/* Summary Preview */}
                            {(() => {
                                const subtotal = quoteItems.reduce((sum, item) => sum + (Number(item.price || 0) * Number(item.quantity || 1)), 0);
                                const discountAmount = subtotal * (Number(quoteDiscountPercent || 0) / 100);
                                const setupFee = quoteWantsSetup ? 1000 : 0;
                                const deliveryFeeNum = Number(quoteDeliveryFee || 0);
                                const finalTotal = Math.max(0, subtotal - discountAmount + deliveryFeeNum + setupFee);

                                return (
                                    <div className="bg-themeCardBg p-4 rounded-xl border border-themeText/10 shadow-sm space-y-2 text-sm text-themeText/80 font-medium">
                                        {quoteDiscountPercent > 0 ? (
                                            <>
                                                <div className="flex justify-between items-center text-xs">
                                                    <span>{language === 'he' ? 'סכום לפני הנחה:' : 'Original Amount:'}</span>
                                                    <span className="line-through text-stone-400 font-bold text-sm">₪{subtotal.toFixed(2)}</span>
                                                </div>
                                                <div className="flex justify-between items-center text-xs text-amber-600 font-bold">
                                                    <span>{language === 'he' ? `אחוזי הנחה (${quoteDiscountPercent}%):` : `Discount (${quoteDiscountPercent}%):`}</span>
                                                    <span>-₪{discountAmount.toFixed(2)}</span>
                                                </div>
                                                <div className="flex justify-between items-center text-xs text-green-600 font-bold pb-1.5 border-b border-themeText/10">
                                                    <span>{language === 'he' ? 'סכום לאחר הנחה:' : 'Amount After Discount:'}</span>
                                                    <span>₪{(subtotal - discountAmount).toFixed(2)}</span>
                                                </div>
                                            </>
                                        ) : (
                                            <div className="flex justify-between text-xs">
                                                <span>{language === 'he' ? 'סכום פריטים:' : 'Subtotal:'}</span>
                                                <span>₪{subtotal.toFixed(2)}</span>
                                            </div>
                                        )}

                                        {quoteDeliveryFee > 0 && (
                                            <div className="flex justify-between text-xs">
                                                <span>🚚 {language === 'he' ? 'דמי משלוח (חלק מהמחיר):' : 'Delivery Fee (Included):'}</span>
                                                <span className="font-bold">₪{quoteDeliveryFee.toFixed(2)}</span>
                                            </div>
                                        )}
                                        {quoteWantsSetup && (
                                            <div className="flex justify-between text-xs">
                                                <span>✨ {language === 'he' ? 'שירותי עריכה ופינוי (חלק מהמחיר):' : 'Setup & Cleanup (Included):'}</span>
                                                <span className="font-bold">₪1,000.00</span>
                                            </div>
                                        )}
                                        <div className="border-t border-themeText/10 pt-2 my-1 flex justify-between text-base font-bold text-themeText">
                                            <span>{language === 'he' ? 'סה"כ לתשלום:' : 'Total Amount:'}</span>
                                            <span className="text-xl text-themePrimary font-serif">₪{finalTotal.toFixed(2)}</span>
                                        </div>

                                        {quoteNotes && (
                                            <div className="text-xs text-themeText/70 pt-2 border-t border-themeText/10">
                                                <span className="font-bold text-themePrimary block mb-0.5">📌 {language === 'he' ? 'הערות להצעה:' : 'Quote Notes:'}</span>
                                                <p className="whitespace-pre-wrap leading-relaxed opacity-90">{quoteNotes}</p>
                                            </div>
                                        )}
                                    </div>
                                );
                            })()}
                        </div>

                        {/* Footer Buttons */}
                        <div className="bg-themeCardBg border-t border-themeText/10 p-4 flex gap-3 shrink-0 shadow-[0_-8px_24px_rgba(0,0,0,0.05)]">
                            <button 
                                onClick={() => setQuoteOrder(null)}
                                className="flex-1 border border-themeText/20 text-themeText font-bold py-3 rounded-xl hover:bg-themeBg/20 transition-all text-sm"
                            >
                                {language === 'he' ? 'ביטול' : 'Cancel'}
                            </button>
                            <button 
                                onClick={handleGenerateQuotePdf}
                                className="flex-1 bg-themePrimary text-themeHeaderBg font-bold py-3 rounded-xl hover:opacity-90 active:scale-95 transition-all shadow-md flex items-center justify-center gap-2 text-sm"
                            >
                                <FileText size={16} />
                                {language === 'he' ? 'הפקת הצעת מחיר' : 'Generate Quote'}
                            </button>
                        </div>
                    </>
                )}
            </AccessibleModal>

            <AccessibleModal
                isOpen={Boolean(quoteSuccessData?.isOpen)}
                onClose={() => setQuoteSuccessData(null)}
                ariaLabel={language === 'he' ? 'הצעת המחיר הופקה בהצלחה' : 'Quote Generated Successfully'}
                dir={language === 'he' ? 'rtl' : 'ltr'}
                overlayClassName="z-[250] bg-stone-900/80 backdrop-blur-sm"
                contentClassName="bg-themeCardBg border border-themeText/10 rounded-2xl max-w-md w-full p-6 shadow-2xl text-center"
            >
                {quoteSuccessData && (
                    <div>
                        <div className="w-12 h-12 bg-green-500/10 rounded-full flex items-center justify-center mx-auto mb-4">
                            <CheckCheck className="text-green-600" size={24} />
                        </div>
                        <h3 className="text-lg font-bold text-themeText mb-2">
                            {language === 'he' ? 'הצעת המחיר הופקה בהצלחה!' : 'Quote Generated Successfully!'}
                        </h3>
                        <p className="text-xs text-themeText/70 mb-6">
                            {language === 'he'
                                ? `הצעת המחיר נשמרה בבסיס הנתונים עבור ${quoteSuccessData.customerName} עם קישור צפייה מאובטח ומוגבל בזמן.`
                                : `The quote was saved for ${quoteSuccessData.customerName} with a scoped expiring link.`}
                        </p>

                        <div className="flex flex-col gap-3">
                            <button
                                onClick={() => {
                                    const orderToQuote = orders.find(o => o.id === quoteSuccessData.orderId);
                                    if (orderToQuote) {
                                        openQuoteDialog(orderToQuote);
                                    } else if (quoteSuccessData.quoteUrl) {
                                        window.open(quoteSuccessData.quoteUrl, '_blank', 'noopener,noreferrer');
                                    }
                                }}
                                className="w-full bg-themePrimary text-themeHeaderBg font-bold py-3 rounded-xl hover:opacity-90 transition-all shadow-md flex items-center justify-center gap-2 text-sm"
                            >
                                <FileText size={16} />
                                <span>{language === 'he' ? 'עריכה / הדפסה חוזרת של ההצעה' : 'Re-open / Print Quote'}</span>
                            </button>

                            <button
                                onClick={() => {
                                    const cleanPhone = cleanPhoneForWhatsapp(quoteSuccessData.customerPhone || '');
                                    const quoteUrl = quoteSuccessData.quoteUrl || '';
                                    const message = language === 'he'
                                        ? `היי ${quoteSuccessData.customerName}, הנה הצעת המחיר המעוצבת שהכנתי עבורך לאירוע:${quoteUrl ? `\n${quoteUrl}` : ''}`
                                        : `Hi ${quoteSuccessData.customerName}, here is the quote proposal for your event:${quoteUrl ? `\n${quoteUrl}` : ''}`;
                                    window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer');
                                }}
                                className="w-full bg-green-600 hover:bg-green-700 text-white font-bold py-3 rounded-xl transition-all shadow-md flex items-center justify-center gap-2 text-sm"
                            >
                                <span>{language === 'he' ? 'שליחה בוואטסאפ ללקוח' : 'Send via WhatsApp to Customer'}</span>
                            </button>

                            {quoteSuccessData.quoteUrl && (
                                <button
                                    onClick={async () => {
                                        await navigator.clipboard?.writeText(quoteSuccessData.quoteUrl);
                                        setFeedback({
                                            isOpen: true,
                                            type: 'success',
                                            title: language === 'he' ? 'הועתק' : 'Copied',
                                            message: language === 'he' ? 'הקישור המאובטח הועתק ללוח.' : 'Scoped quote link copied to clipboard.',
                                        });
                                    }}
                                    className="w-full border border-themeText/25 text-themeText font-bold py-3 rounded-xl hover:bg-themeBg/20 transition-all text-sm flex items-center justify-center gap-2"
                                >
                                    <Copy size={15} />
                                    <span>{language === 'he' ? 'העתקת קישור מאובטח להצעה' : 'Copy Scoped Quote Link'}</span>
                                </button>
                            )}

                            <button
                                onClick={() => setQuoteSuccessData(null)}
                                className="w-full bg-stone-100 hover:bg-stone-200 text-stone-700 font-bold py-2.5 rounded-xl transition-all text-xs"
                            >
                                {language === 'he' ? 'סגור' : 'Close'}
                            </button>
                        </div>
                    </div>
                )}
            </AccessibleModal>
        </div>
    );
};
