/**
 * book-fair.js - Cairo International Book Fair Planner & Companion
 * Manages fair budget (EGP), hall/booth-grouped shopping plan, duplicate detection
 * against existing library, one-tap mobile checklist, wishlist import,
 * one-click migration to main library, favorite publishers directory, and events schedule.
 */

import {
  getAllBooks,
  saveBook,
  saveBooksBatch,
  getWishlist,
  getBookFairItems,
  saveBookFairItem,
  deleteBookFairItem,
  getSetting,
  setSetting
} from '../db.js';
import { createEmptyBook, DEFAULT_CATEGORIES, getCategoryLabel } from '../models.js';
import { isRTL, normalizeSearch, formatNumber } from '../i18n.js';
import { downloadFile } from '../utils/csv-excel.js';
import { CIBF_2027_PUBLISHERS } from '../data/cibf-2027-publishers.js';
import {
  PUBLISHER_CATEGORIES,
  getPublisherCategoryMeta,
  classifyPublisher,
  parsePublishersFromPdf,
  parsePublishersFromText,
  exportPublishersToCSV
} from '../utils/pdf-publisher-parser.js';

const HALL_OPTIONS = [
  { id: 'hall_1', label: 'قاعة 1' },
  { id: 'hall_2', label: 'قاعة 2' },
  { id: 'hall_3', label: 'قاعة 3' },
  { id: 'hall_4', label: 'قاعة 4' },
  { id: 'hall_5', label: 'قاعة 5' },
  { id: 'hall_6', label: 'قاعة 6' },
  { id: 'unassigned', label: 'قاعة غير محددة' }
];

const STATUS_META = {
  pending: { label: 'متبقي للشراء', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.14)' },
  purchased: { label: 'تم الشراء ✓', color: '#22c55e', bg: 'rgba(34, 197, 94, 0.14)' },
  out_of_stock: { label: 'نفد من الدار', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.14)' },
  postponed: { label: 'مؤجل', color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.14)' }
};

const PRIORITY_META = {
  high: { label: 'أولوية قصوى 🔥', color: '#ef4444' },
  medium: { label: 'مهم ⭐', color: '#c59b27' },
  low: { label: 'اختياري', color: '#94a3b8' }
};

let activeSubTab = 'plan'; // 'plan' | 'publishers' | 'events'
let groupBy = 'hall'; // 'hall' | 'publisher' | 'none'
let statusFilter = 'all'; // 'all' | 'pending' | 'purchased' | 'out_of_stock' | 'high'
let searchQuery = '';
let pubCatFilter = 'featured'; // 'featured' | 'all' | category id
let pubHallFilter = 'all'; // 'all' | 'hall_1'..'hall_6'
let pubSearchQuery = '';
let pubDisplayLimit = 60;

export async function renderBookFairView(container, navigateTo) {
  const [libraryBooks, fairItems, wishlist, savedConfig] = await Promise.all([
    getAllBooks(false),
    getBookFairItems(),
    getWishlist(),
    getSetting('bookFairConfig', null)
  ]);

  const config = {
    edition: savedConfig?.edition || 'معرض القاهرة الدولي للكتاب 2027',
    budget: Number(savedConfig?.budget) || 3000,
    publishers: Array.isArray(savedConfig?.publishers) ? savedConfig.publishers : [],
    events: Array.isArray(savedConfig?.events) ? savedConfig.events : [],
    cibf2027Seeded: Boolean(savedConfig?.cibf2027Seeded)
  };

  // Auto-seed offline CIBF 2027 directory (930 publishers across Halls 1..6 + featured maps)
  if (!config.cibf2027Seeded && CIBF_2027_PUBLISHERS.length > 0) {
    const existingKeys = new Set(config.publishers.map(p => `${p.hall}_${p.booth}_${normalizeSearch(p.name)}`));
    for (const pub of CIBF_2027_PUBLISHERS) {
      const key = `${pub.hall}_${pub.booth}_${normalizeSearch(pub.name)}`;
      if (!existingKeys.has(key)) {
        config.publishers.push({ ...pub });
        existingKeys.add(key);
      }
    }
    config.cibf2027Seeded = true;
    await setSetting('bookFairConfig', config);
  }

  // Precompute normalized library titles for fast duplicate detection
  const libraryTitleMap = buildLibraryLookup(libraryBooks);

  // Calculate budget metrics
  const estimatedTotal = fairItems.reduce((sum, i) => sum + (Number(i.estimatedPrice) || 0), 0);
  const actualSpent = fairItems
    .filter(i => i.status === 'purchased')
    .reduce((sum, i) => sum + (Number(i.actualPrice ?? i.estimatedPrice) || 0), 0);
  const remainingBudget = config.budget - actualSpent;
  const budgetPct = config.budget > 0 ? Math.min(100, Math.round((actualSpent / config.budget) * 100)) : 0;
  const purchasedCount = fairItems.filter(i => i.status === 'purchased').length;
  const unmigratedPurchased = fairItems.filter(i => i.status === 'purchased' && !i.migratedToLibrary);

  const remainingColor = remainingBudget < 0
    ? '#ef4444'
    : (remainingBudget < config.budget * 0.2 ? '#f59e0b' : '#22c55e');

  container.innerHTML = `
    <div class="view-container">
      <!-- Header -->
      <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: var(--space-lg); flex-wrap: wrap; gap: var(--space-sm);">
        <div>
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <h2 style="color: var(--accent-gold); margin: 0;">🎪 معرض القاهرة الدولي للكتاب</h2>
            <button class="badge" id="btn-edit-edition" style="cursor: pointer; border: 1px solid var(--accent-gold); background: rgba(197, 155, 39, 0.12); color: var(--accent-gold);" title="تعديل اسم الدورة">
              ✏️ ${escapeHtml(config.edition)}
            </button>
          </div>
          <p style="font-size: 0.85rem; color: var(--text-muted); margin: 4px 0 0 0;">
            خطة الشراء والميزانية والقاعات • تعمل 100% بدون إنترنت داخل المعرض
          </p>
        </div>

        <div style="display: flex; gap: var(--space-xs); flex-wrap: wrap;">
          ${wishlist.length > 0 ? `
            <button class="btn btn-sm btn-secondary" id="btn-import-wishlist">
              ✨ استيراد من الرغبات (${formatNumber(wishlist.length)})
            </button>
          ` : ''}
          ${unmigratedPurchased.length > 0 ? `
            <button class="btn btn-sm btn-brass" id="btn-migrate-all">
              📚 ترحيل المشتريات للمكتبة (${formatNumber(unmigratedPurchased.length)})
            </button>
          ` : ''}
          <button class="btn btn-sm btn-primary" id="btn-add-fair-book">
            + إضافة كتاب للخطة
          </button>
        </div>
      </div>

      <!-- Budget & Progress Dashboard -->
      <div class="stats-cards-grid" style="margin-bottom: var(--space-md);">
        <div class="stat-card" id="card-edit-budget" style="cursor: pointer;" title="اضغط لتعديل الميزانية">
          <span class="stat-card-number">${formatNumber(config.budget)} ج.م</span>
          <span class="stat-card-label">الميزانية المحددة ✏️</span>
        </div>
        <div class="stat-card">
          <span class="stat-card-number" style="color: var(--accent-gold);">${formatNumber(estimatedTotal)} ج.م</span>
          <span class="stat-card-label">التكلفة التقديرية (${formatNumber(fairItems.length)} كتاب)</span>
        </div>
        <div class="stat-card">
          <span class="stat-card-number" style="color: #3b82f6;">${formatNumber(actualSpent)} ج.م</span>
          <span class="stat-card-label">المصروف الفعلي (${formatNumber(purchasedCount)}/${formatNumber(fairItems.length)})</span>
        </div>
        <div class="stat-card">
          <span class="stat-card-number" style="color: ${remainingColor};">${formatNumber(remainingBudget)} ج.م</span>
          <span class="stat-card-label">${remainingBudget < 0 ? 'تجاوز الميزانية ⚠️' : 'المتبقي من الميزانية'}</span>
        </div>
      </div>

      <!-- Budget Progress Bar -->
      <div class="goal-progress-widget" style="margin-bottom: var(--space-lg); padding: var(--space-sm) var(--space-md);">
        <div style="display: flex; justify-content: space-between; font-size: 0.8rem; color: var(--text-secondary);">
          <span>نسبة الإنفاق من الميزانية: <strong>${formatNumber(budgetPct)}%</strong></span>
          <span>تم شراء ${formatNumber(purchasedCount)} من أصل ${formatNumber(fairItems.length)} كتاب</span>
        </div>
        <div class="goal-progress-bar-bg" style="margin: 6px 0 0 0;">
          <div class="goal-progress-bar-fill" style="width: ${budgetPct}%; background: ${remainingBudget < 0 ? '#ef4444' : 'var(--accent-gold)'};"></div>
        </div>
      </div>

      <!-- Sub-Navigation Tabs -->
      <div class="filter-chips-row" style="margin-bottom: var(--space-lg);">
        <button class="filter-chip ${activeSubTab === 'plan' ? 'active' : ''}" data-subtab="plan">
          📋 خطة الشراء والقاعات (${formatNumber(fairItems.length)})
        </button>
        <button class="filter-chip ${activeSubTab === 'publishers' ? 'active' : ''}" data-subtab="publishers">
          🏢 دليل دور النشر (${formatNumber(config.publishers.length)})
        </button>
        <button class="filter-chip ${activeSubTab === 'events' ? 'active' : ''}" data-subtab="events">
          📅 الندوات والتوقيعات (${formatNumber(config.events.length)})
        </button>
      </div>

      <!-- Sub-Tab Content -->
      <div id="fair-subtab-content">
        ${activeSubTab === 'plan' ? renderPlanSubTab(fairItems, libraryTitleMap) : ''}
        ${activeSubTab === 'publishers' ? renderPublishersSubTab(config.publishers) : ''}
        ${activeSubTab === 'events' ? renderEventsSubTab(config.events) : ''}
      </div>

      <!-- Modal Mount -->
      <div id="fair-modal-mount"></div>
    </div>
  `;

  attachMainEvents({ container, navigateTo, libraryBooks, libraryTitleMap, fairItems, wishlist, config });
}

// ---------------- SUB-TAB RENDERERS ---------------- //

function renderPlanSubTab(fairItems, libraryTitleMap) {
  const filtered = filterFairItems(fairItems);

  return `
    <!-- Toolbar: Search, Grouping, Print -->
    <div style="display: flex; flex-direction: column; gap: var(--space-sm); margin-bottom: var(--space-md);">
      <div style="display: flex; gap: var(--space-sm); flex-wrap: wrap; align-items: center;">
        <input type="text" id="fair-search-input" class="form-control btn-sm" style="flex: 1; min-width: 200px;" placeholder="🔍 ابحث باسم الكتاب، المؤلف، أو دار النشر..." value="${escapeHtml(searchQuery)}">

        <select id="fair-groupby-select" class="form-control btn-sm" style="width: auto;">
          <option value="hall" ${groupBy === 'hall' ? 'selected' : ''}>تجميع حسب: القاعة 🏛️</option>
          <option value="publisher" ${groupBy === 'publisher' ? 'selected' : ''}>تجميع حسب: دار النشر 🏢</option>
          <option value="none" ${groupBy === 'none' ? 'selected' : ''}>عرض الكل (بدون تجميع)</option>
        </select>

        ${fairItems.length > 0 ? `
          <button class="btn btn-sm btn-secondary" id="btn-print-fair-plan" title="طباعة خطة المعرض">
            🖨️ طباعة الخطة
          </button>
        ` : ''}
      </div>

      <div class="filter-chips-row">
        <button class="filter-chip ${statusFilter === 'all' ? 'active' : ''}" data-status="all">الكل (${formatNumber(fairItems.length)})</button>
        <button class="filter-chip ${statusFilter === 'pending' ? 'active' : ''}" data-status="pending">متبقي للشراء (${formatNumber(fairItems.filter(i => i.status === 'pending').length)})</button>
        <button class="filter-chip ${statusFilter === 'purchased' ? 'active' : ''}" data-status="purchased">تم الشراء ✓ (${formatNumber(fairItems.filter(i => i.status === 'purchased').length)})</button>
        <button class="filter-chip ${statusFilter === 'out_of_stock' ? 'active' : ''}" data-status="out_of_stock">نفد / مؤجل</button>
        <button class="filter-chip ${statusFilter === 'high' ? 'active' : ''}" data-status="high">أولوية قصوى 🔥</button>
      </div>
    </div>

    ${filtered.length === 0 ? `
      <div class="stat-card" style="text-align: center; padding: var(--space-xl); color: var(--text-muted);">
        <div style="font-size: 2.5rem; margin-bottom: var(--space-sm);">🎪</div>
        <h3>${fairItems.length === 0 ? 'خطة المعرض فارغة حالياً' : 'لا توجد نتائج مطابقة للبحث أو التصفية'}</h3>
        <p style="font-size: 0.85rem; margin-top: 4px;">
          أضف الكتب التي تخطط لشرائها مع القاعة ودار النشر لتنظيم جولتك داخل المعرض!
        </p>
      </div>
    ` : renderGroupedFairItems(filtered, libraryTitleMap)}
  `;
}

function renderGroupedFairItems(items, libraryTitleMap) {
  if (groupBy === 'none') {
    return renderFairCardsGrid(items, libraryTitleMap);
  }

  const groups = new Map();
  items.forEach(item => {
    let key = 'غير محدد';
    if (groupBy === 'hall') {
      const hallObj = HALL_OPTIONS.find(h => h.id === item.hall);
      key = hallObj ? hallObj.label : 'قاعة غير محددة';
    } else if (groupBy === 'publisher') {
      key = item.publisher?.trim() || 'دار نشر غير محددة';
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  });

  // Sort hall keys in order
  const sortedEntries = Array.from(groups.entries()).sort((a, b) => a[0].localeCompare(b[0], 'ar'));

  return sortedEntries.map(([groupName, groupItems]) => {
    const groupEst = groupItems.reduce((s, x) => s + (Number(x.estimatedPrice) || 0), 0);
    return `
      <div style="margin-bottom: var(--space-xl);">
        <div style="display: flex; justify-content: space-between; align-items: center; padding-bottom: 6px; margin-bottom: var(--space-sm); border-bottom: 2px solid var(--border-color);">
          <h3 style="margin: 0; font-size: 1.05rem; color: var(--accent-gold);">
            ${groupBy === 'hall' ? '🏛️' : '🏢'} ${escapeHtml(groupName)}
            <span style="font-size: 0.8rem; color: var(--text-muted); font-weight: normal;">(${formatNumber(groupItems.length)} كتب)</span>
          </h3>
          <span style="font-size: 0.82rem; color: var(--text-secondary);">التقديري: ${formatNumber(groupEst)} ج.م</span>
        </div>
        ${renderFairCardsGrid(groupItems, libraryTitleMap)}
      </div>
    `;
  }).join('');
}

function renderFairCardsGrid(items, libraryTitleMap) {
  return `
    <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: var(--space-md);">
      ${items.map(item => renderFairItemCard(item, libraryTitleMap)).join('')}
    </div>
  `;
}

function renderFairItemCard(item, libraryTitleMap) {
  const st = STATUS_META[item.status] || STATUS_META.pending;
  const pr = PRIORITY_META[item.priority] || PRIORITY_META.medium;
  const dupMatch = findDuplicateInLibrary(item.title, libraryTitleMap);
  const hallLabel = HALL_OPTIONS.find(h => h.id === item.hall)?.label || '';
  const priceDisplay = item.status === 'purchased' && item.actualPrice != null
    ? `${formatNumber(item.actualPrice)} ج.م (فعلي)`
    : (item.estimatedPrice ? `~${formatNumber(item.estimatedPrice)} ج.م` : 'السعر غير محدد');

  return `
    <div class="stat-card" style="padding: var(--space-md); display: flex; flex-direction: column; justify-content: space-between; border-inline-start: 4px solid ${st.color};">
      <div>
        <!-- Top Badges -->
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 6px; flex-wrap: wrap;">
          <span class="badge" style="background: ${st.bg}; color: ${st.color}; font-weight: 700;">
            ${st.label}
          </span>
          <span style="font-size: 0.75rem; color: ${pr.color}; font-weight: 600;">
            ${pr.label}
          </span>
        </div>

        <!-- Duplicate Warning -->
        ${dupMatch ? `
          <div style="background: rgba(239, 68, 68, 0.12); border: 1px solid rgba(239, 68, 68, 0.4); color: #ef4444; font-size: 0.76rem; padding: 4px 8px; border-radius: 4px; margin-bottom: 6px;">
            ⚠️ قد يكون موجوداً بمكتبتك: <strong>${escapeHtml(dupMatch.title)}</strong>
          </div>
        ` : ''}

        <!-- Title & Author -->
        <h4 style="margin: 0 0 2px 0; font-size: 1.02rem; color: var(--text-primary);">${escapeHtml(item.title)}</h4>
        ${item.author ? `<p style="margin: 0 0 6px 0; font-size: 0.82rem; color: var(--text-secondary);">✍️ ${escapeHtml(item.author)}</p>` : ''}

        <!-- Location & Price Metadata -->
        <div style="font-size: 0.8rem; color: var(--text-muted); display: flex; flex-direction: column; gap: 3px; margin-top: 6px;">
          ${item.publisher || hallLabel || item.booth ? `
            <div>
              🏢 ${escapeHtml(item.publisher || 'دار غير محددة')}
              ${hallLabel && item.hall !== 'unassigned' ? ` • <strong style="color: var(--accent-gold);">${hallLabel}</strong>` : ''}
              ${item.booth ? ` • جناح <strong>${escapeHtml(item.booth)}</strong>` : ''}
            </div>
          ` : ''}
          <div>
            💰 <strong style="color: var(--text-primary);">${priceDisplay}</strong>
            ${item.category ? ` • 📚 ${escapeHtml(getCategoryLabel(item.category, isRTL() ? 'ar' : 'en'))}` : ''}
          </div>
          ${item.notes ? `<div style="font-style: italic; margin-top: 2px;">📝 ${escapeHtml(item.notes)}</div>` : ''}
        </div>
      </div>

      <!-- Action Footer -->
      <div style="display: flex; gap: 6px; flex-wrap: wrap; margin-top: var(--space-md); padding-top: var(--space-xs); border-top: 1px solid var(--border-color-subtle);">
        ${item.status !== 'purchased' ? `
          <button class="btn btn-sm btn-primary btn-mark-purchased" data-id="${item.id}" style="flex: 1;">
            ✓ تم الشراء
          </button>
        ` : (!item.migratedToLibrary ? `
          <button class="btn btn-sm btn-brass btn-migrate-one" data-id="${item.id}" style="flex: 1;">
            📚 ترحيل للمكتبة
          </button>
        ` : `
          <span class="badge" style="flex: 1; text-align: center; background: rgba(34, 197, 94, 0.12); color: #22c55e;">
            ✅ تم الترحيل للمكتبة
          </span>
        `)}
        <button class="btn btn-sm btn-secondary btn-edit-fair-item" data-id="${item.id}" title="تعديل">✏️</button>
        <button class="btn btn-sm btn-icon btn-delete-fair-item" data-id="${item.id}" style="color: #ef4444;" title="حذف">🗑️</button>
      </div>
    </div>
  `;
}

function renderPublishersSubTab(publishers) {
  const filteredPubs = publishers.filter(p => {
    const cat = p.category || classifyPublisher(p.name, p.notes);
    if (pubCatFilter === 'featured' && !p.isFeatured) return false;
    if (pubCatFilter !== 'all' && pubCatFilter !== 'featured' && cat !== pubCatFilter) return false;
    if (pubHallFilter !== 'all' && p.hall !== pubHallFilter) return false;
    if (pubSearchQuery.trim()) {
      const q = normalizeSearch(pubSearchQuery);
      const hay = normalizeSearch(`${p.name} ${p.booth || ''} ${p.notes || ''} ${p.specialty || ''}`);
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // Sort featured first, then by hall and booth
  const sortedPubs = [...filteredPubs].sort((a, b) => {
    if (Boolean(b.isFeatured) !== Boolean(a.isFeatured)) return b.isFeatured ? 1 : -1;
    return (a.hall || '').localeCompare(b.hall || '') || (a.booth || '').localeCompare(b.booth || '', undefined, { numeric: true });
  });

  const visiblePubs = sortedPubs.slice(0, pubDisplayLimit);
  const featuredCount = publishers.filter(p => p.isFeatured).length;

  // Count per category
  const catCounts = {};
  PUBLISHER_CATEGORIES.forEach(c => { catCounts[c.id] = 0; });
  publishers.forEach(p => {
    const cat = p.category || classifyPublisher(p.name, p.notes);
    catCounts[cat] = (catCounts[cat] || 0) + 1;
  });

  return `
    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: var(--space-md); flex-wrap: wrap; gap: var(--space-sm);">
      <p style="font-size: 0.85rem; color: var(--text-muted); margin: 0;">
        دليل المعرض الكامل محفوظ <strong>أوفلاين</strong> (${formatNumber(publishers.length)} دار نشر في 6 صالات) • اضغط ⭐ لتمييز أي دار كمفضلة.
      </p>
      <div style="display: flex; gap: var(--space-xs); flex-wrap: wrap;">
        <button class="btn btn-sm btn-brass" id="btn-import-publishers-file">📥 استيراد ملف (PDF / CSV)</button>
        ${publishers.length > 0 ? `
          <button class="btn btn-sm btn-secondary" id="btn-export-publishers-csv">📤 تصدير CSV</button>
          <button class="btn btn-sm btn-icon" id="btn-clear-publishers" style="color: #ef4444;" title="مسح الدليل">🗑️</button>
        ` : ''}
        <button class="btn btn-sm btn-primary" id="btn-add-publisher">+ إضافة دار نشر</button>
      </div>
    </div>

    ${publishers.length > 0 ? `
      <div style="display: flex; flex-direction: column; gap: var(--space-sm); margin-bottom: var(--space-md);">
        <div style="display: flex; gap: var(--space-sm); flex-wrap: wrap;">
          <input type="text" id="pub-search-input" class="form-control btn-sm" style="flex: 1; min-width: 200px;" placeholder="🔍 ابحث باسم الدار، رقم الجناح (مثل B5)، الدولة، أو التخصص..." value="${escapeHtml(pubSearchQuery)}">
          <select id="pub-hall-filter" class="form-control btn-sm" style="width: auto;">
            <option value="all" ${pubHallFilter === 'all' ? 'selected' : ''}>كل الصالات (1–6)</option>
            ${HALL_OPTIONS.map(h => `<option value="${h.id}" ${pubHallFilter === h.id ? 'selected' : ''}>${h.label}</option>`).join('')}
          </select>
        </div>
        <div class="filter-chips-row">
          <button class="filter-chip ${pubCatFilter === 'featured' ? 'active' : ''}" data-pubcat="featured" style="${pubCatFilter === 'featured' ? '' : 'border-color: var(--accent-gold); color: var(--accent-gold);'}">
            ⭐ الأشهر والمفضلة (${formatNumber(featuredCount)})
          </button>
          <button class="filter-chip ${pubCatFilter === 'all' ? 'active' : ''}" data-pubcat="all">
            الكل (${formatNumber(publishers.length)})
          </button>
          ${PUBLISHER_CATEGORIES.filter(c => catCounts[c.id] > 0).map(c => `
            <button class="filter-chip ${pubCatFilter === c.id ? 'active' : ''}" data-pubcat="${c.id}">
              ${c.label} (${formatNumber(catCounts[c.id])})
            </button>
          `).join('')}
        </div>
      </div>
    ` : ''}

    ${visiblePubs.length === 0 ? `
      <div class="stat-card" style="text-align: center; padding: var(--space-xl); color: var(--text-muted);">
        <div style="font-size: 2.5rem; margin-bottom: var(--space-sm);">🏢</div>
        <h3>${publishers.length === 0 ? 'لم تقم بحفظ دور نشر بعد' : 'لا توجد دور نشر مطابقة للتصنيف أو البحث'}</h3>
        <p style="font-size: 0.85rem;">جرّب تغيير الصالة أو الضغط على «الكل» لعرض جميع دور النشر.</p>
      </div>
    ` : `
      <div style="font-size: 0.8rem; color: var(--text-muted); margin-bottom: var(--space-sm);">
        عرض ${formatNumber(visiblePubs.length)} من أصل ${formatNumber(sortedPubs.length)} دار نشر
      </div>
      <div id="publishers-cards-grid" style="display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: var(--space-md);">
        ${visiblePubs.map((pub) => {
          const origIdx = publishers.indexOf(pub);
          const hallLabel = HALL_OPTIONS.find(h => h.id === pub.hall)?.label || pub.hall || '';
          const catMeta = getPublisherCategoryMeta(pub.category || classifyPublisher(pub.name, pub.notes));
          return `
            <div class="stat-card" style="padding: var(--space-md); display: flex; flex-direction: column; justify-content: space-between; border-inline-start: 4px solid ${pub.isFeatured ? 'var(--accent-gold)' : catMeta.color};">
              <div>
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 6px;">
                  <span class="badge" style="font-size: 0.72rem; background: rgba(255,255,255,0.06); color: ${catMeta.color}; border: 1px solid ${catMeta.color}40;">
                    ${catMeta.label}
                  </span>
                  <button class="btn btn-sm btn-icon btn-toggle-featured-pub" data-idx="${origIdx}" title="${pub.isFeatured ? 'إزالة من المفضلة' : 'إضافة للأشهر/المفضلة'}" style="font-size: 1rem; color: ${pub.isFeatured ? '#f59e0b' : 'var(--text-muted)'};">
                    ${pub.isFeatured ? '★' : '☆'}
                  </button>
                </div>
                <h4 style="margin: 0 0 4px 0; color: var(--accent-gold);">🏢 ${escapeHtml(pub.name)}</h4>
                <div style="font-size: 0.85rem; color: var(--text-primary); margin-bottom: 4px;">
                  ${hallLabel && pub.hall !== 'unassigned' ? `<span>🏛️ <strong>${escapeHtml(hallLabel)}</strong></span>` : ''}
                  ${pub.booth ? `<span> • 📍 جناح <strong style="color: var(--accent-gold);">${escapeHtml(pub.booth)}</strong></span>` : ''}
                </div>
                ${pub.notes ? `<p style="font-size: 0.78rem; color: var(--text-muted); margin: 4px 0 0 0; line-height: 1.4;">${escapeHtml(pub.notes)}</p>` : ''}
              </div>
              <div style="display: flex; justify-content: flex-end; gap: 6px; margin-top: var(--space-sm); padding-top: 6px; border-top: 1px solid var(--border-color-subtle);">
                <button class="btn btn-sm btn-secondary btn-edit-publisher" data-idx="${origIdx}" title="تعديل">✏️</button>
                <button class="btn btn-sm btn-icon btn-del-publisher" data-idx="${origIdx}" style="color: #ef4444;" title="حذف">🗑️</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
      ${sortedPubs.length > visiblePubs.length ? `
        <div style="text-align: center; margin-top: var(--space-lg);">
          <button class="btn btn-secondary" id="btn-load-more-pubs">
            عرض المزيد (${formatNumber(sortedPubs.length - visiblePubs.length)} متبقي)
          </button>
        </div>
      ` : ''}
    `}
  `;
}

function renderEventsSubTab(events) {
  return `
    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: var(--space-md); flex-wrap: wrap; gap: var(--space-sm);">
      <p style="font-size: 0.85rem; color: var(--text-muted); margin: 0;">
        سجّل مواعيد الندوات الثقافية وحفلات التوقيع واللقاءات التي تنوي حضورها.
      </p>
      <button class="btn btn-sm btn-primary" id="btn-add-event">+ إضافة فعالية / توقيع</button>
    </div>

    ${events.length === 0 ? `
      <div class="stat-card" style="text-align: center; padding: var(--space-xl); color: var(--text-muted);">
        <div style="font-size: 2.5rem; margin-bottom: var(--space-sm);">📅</div>
        <h3>لا توجد فعاليات مسجلة</h3>
        <p style="font-size: 0.85rem;">أضف مواعيد حفلات التوقيع أو الندوات حتى لا تفوتك أثناء جولتك!</p>
      </div>
    ` : `
      <div style="display: flex; flex-direction: column; gap: var(--space-sm);">
        ${events.map((ev, idx) => `
          <div class="stat-card" style="padding: var(--space-md); display: flex; justify-content: space-between; align-items: center; gap: var(--space-sm); opacity: ${ev.done ? '0.65' : '1'};">
            <div style="display: flex; align-items: flex-start; gap: 10px; flex: 1;">
              <input type="checkbox" class="chk-toggle-event" data-idx="${idx}" ${ev.done ? 'checked' : ''} style="width: 18px; height: 18px; margin-top: 3px; cursor: pointer;">
              <div>
                <h4 style="margin: 0; ${ev.done ? 'text-decoration: line-through;' : ''}">${escapeHtml(ev.title)}</h4>
                <div style="font-size: 0.82rem; color: var(--text-secondary); margin-top: 2px;">
                  ${ev.datetime ? `🕒 ${escapeHtml(ev.datetime)}` : ''}
                  ${ev.location ? ` • 📍 ${escapeHtml(ev.location)}` : ''}
                </div>
              </div>
            </div>
            <div style="display: flex; gap: 6px; align-items: center;">
              <button class="btn btn-sm btn-secondary btn-edit-event" data-idx="${idx}" title="تعديل">✏️</button>
              <button class="btn btn-sm btn-icon btn-del-event" data-idx="${idx}" style="color: #ef4444;" title="حذف">🗑️</button>
            </div>
          </div>
        `).join('')}
      </div>
    `}
  `;
}

// ---------------- EVENTS & MODAL ---------------- //

function attachMainEvents(ctx) {
  const { container, navigateTo, libraryTitleMap, fairItems, wishlist, config } = ctx;
  const rerender = () => renderBookFairView(container, navigateTo);

  // Edit edition name or budget via clean modal
  container.querySelector('#btn-edit-edition')?.addEventListener('click', () => {
    openFairSettingsModal(ctx);
  });

  container.querySelector('#card-edit-budget')?.addEventListener('click', () => {
    openFairSettingsModal(ctx);
  });

  // Sub-tab switching
  container.querySelectorAll('[data-subtab]').forEach(btn => {
    btn.addEventListener('click', () => {
      activeSubTab = btn.dataset.subtab;
      rerender();
    });
  });

  // Import from Wishlist
  container.querySelector('#btn-import-wishlist')?.addEventListener('click', async () => {
    if (wishlist.length === 0) return;
    const existingNorm = new Set(fairItems.map(i => normalizeSearch(i.title)));
    let added = 0;
    for (const w of wishlist) {
      if (!existingNorm.has(normalizeSearch(w.title))) {
        await saveBookFairItem({
          title: w.title,
          author: w.author || '',
          publisher: '',
          hall: 'unassigned',
          booth: '',
          category: 'arabic_literature',
          estimatedPrice: w.estimatedPrice || 0,
          actualPrice: null,
          priority: w.priority || 'medium',
          status: 'pending',
          notes: w.notes || 'مستورد من قائمة الرغبات',
          migratedToLibrary: false
        });
        added++;
      }
    }
    alert(added > 0 ? `✅ تم استيراد ${added} كتاباً من قائمة الرغبات إلى خطة المعرض!` : 'جميع كتب قائمة الرغبات موجودة بالفعل في خطة المعرض.');
    rerender();
  });

  // Bulk migrate purchased items to library
  container.querySelector('#btn-migrate-all')?.addEventListener('click', async () => {
    const toMigrate = fairItems.filter(i => i.status === 'purchased' && !i.migratedToLibrary);
    if (toMigrate.length === 0) return;
    if (!confirm(`هل تريد ترحيل ${toMigrate.length} كتاباً من مشتريات المعرض إلى مكتبتك الرئيسية؟`)) return;

    const newBooks = toMigrate.map(item => buildLibraryBookFromFairItem(item, config.edition));
    await saveBooksBatch(newBooks);
    for (const item of toMigrate) {
      item.migratedToLibrary = true;
      await saveBookFairItem(item);
    }
    alert(`🎉 تم ترحيل ${newBooks.length} كتاباً إلى مكتبتك بنجاح!`);
    rerender();
  });

  // Add Fair Book modal
  container.querySelector('#btn-add-fair-book')?.addEventListener('click', () => {
    openFairBookModal(ctx, null);
  });

  // Plan Sub-Tab Controls
  const searchInput = container.querySelector('#fair-search-input');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      const mount = container.querySelector('#fair-subtab-content');
      if (mount) {
        mount.innerHTML = renderPlanSubTab(fairItems, libraryTitleMap);
        attachPlanItemEvents(ctx);
      }
    });
  }

  container.querySelector('#fair-groupby-select')?.addEventListener('change', (e) => {
    groupBy = e.target.value;
    rerender();
  });

  container.querySelectorAll('[data-status]').forEach(chip => {
    chip.addEventListener('click', () => {
      statusFilter = chip.dataset.status;
      rerender();
    });
  });

  container.querySelector('#btn-print-fair-plan')?.addEventListener('click', () => {
    printFairChecklist(fairItems, config);
  });

  attachPlanItemEvents(ctx);

  // Publishers events
  attachPublisherSubEvents(ctx);

  // Events schedule handlers
  container.querySelector('#btn-add-event')?.addEventListener('click', () => {
    openEventModal(ctx, null);
  });

  container.querySelectorAll('.btn-edit-event').forEach(btn => {
    btn.addEventListener('click', () => {
      openEventModal(ctx, Number(btn.dataset.idx));
    });
  });

  container.querySelectorAll('.chk-toggle-event').forEach(chk => {
    chk.addEventListener('change', async () => {
      const idx = Number(chk.dataset.idx);
      if (config.events[idx]) {
        config.events[idx].done = chk.checked;
        await setSetting('bookFairConfig', config);
        rerender();
      }
    });
  });

  container.querySelectorAll('.btn-del-event').forEach(btn => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.idx);
      config.events.splice(idx, 1);
      await setSetting('bookFairConfig', config);
      rerender();
    });
  });
}

function attachPlanItemEvents(ctx) {
  const { container, navigateTo, fairItems, config } = ctx;
  const rerender = () => renderBookFairView(container, navigateTo);

  // Mark purchased via clean modal
  container.querySelectorAll('.btn-mark-purchased').forEach(btn => {
    btn.addEventListener('click', () => {
      const item = fairItems.find(i => i.id === btn.dataset.id);
      if (item) openPurchaseModal(ctx, item);
    });
  });

  // Migrate single item to library
  container.querySelectorAll('.btn-migrate-one').forEach(btn => {
    btn.addEventListener('click', async () => {
      const item = fairItems.find(i => i.id === btn.dataset.id);
      if (!item) return;
      const newBook = buildLibraryBookFromFairItem(item, config.edition);
      await saveBook(newBook);
      item.migratedToLibrary = true;
      await saveBookFairItem(item);
      alert(`✅ تم إضافة "${item.title}" إلى مكتبتك بنجاح!`);
      rerender();
    });
  });

  // Edit item
  container.querySelectorAll('.btn-edit-fair-item').forEach(btn => {
    btn.addEventListener('click', () => {
      const item = fairItems.find(i => i.id === btn.dataset.id);
      if (item) openFairBookModal(ctx, item);
    });
  });

  // Delete item
  container.querySelectorAll('.btn-delete-fair-item').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (confirm('حذف هذا الكتاب من خطة المعرض؟')) {
        await deleteBookFairItem(btn.dataset.id);
        rerender();
      }
    });
  });
}

function openFairBookModal(ctx, existingItem) {
  const { container, navigateTo, libraryTitleMap, config } = ctx;
  const modalMount = container.querySelector('#fair-modal-mount');
  if (!modalMount) return;

  const item = existingItem || {
    title: '',
    author: '',
    publisher: '',
    hall: 'hall_1',
    booth: '',
    category: 'arabic_literature',
    estimatedPrice: '',
    actualPrice: '',
    priority: 'high',
    status: 'pending',
    notes: '',
    migratedToLibrary: false
  };

  modalMount.innerHTML = `
    <div style="position: fixed; inset: 0; background: rgba(0,0,0,0.65); z-index: 120; display: flex; align-items: center; justify-content: center; padding: var(--space-md);">
      <div class="stat-card" style="width: 100%; max-width: 520px; max-height: 90vh; overflow-y: auto; padding: var(--space-lg); background: var(--bg-surface-elevated, var(--bg-surface));">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: var(--space-md);">
          <h3 style="margin: 0; color: var(--accent-gold);">${existingItem ? '✏️ تعديل كتاب في الخطة' : '🎪 إضافة كتاب لخطة المعرض'}</h3>
          <button class="btn btn-sm btn-icon" id="btn-close-fair-modal">✕</button>
        </div>

        <div id="fair-dup-warning" style="display: none; background: rgba(239,68,68,0.14); border: 1px solid #ef4444; color: #ef4444; padding: 8px 12px; border-radius: 6px; font-size: 0.82rem; margin-bottom: var(--space-sm);"></div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-sm);">
          <div class="form-group" style="grid-column: span 2;">
            <label class="form-label">اسم الكتاب *</label>
            <input type="text" id="fm-title" class="form-control" value="${escapeHtml(item.title)}" placeholder="أدخل اسم الكتاب">
          </div>

          <div class="form-group">
            <label class="form-label">المؤلف</label>
            <input type="text" id="fm-author" class="form-control" value="${escapeHtml(item.author || '')}">
          </div>

          <div class="form-group">
            <label class="form-label">التصنيف</label>
            <select id="fm-category" class="form-control">
              ${DEFAULT_CATEGORIES.map(c => `<option value="${c.id}" ${item.category === c.id ? 'selected' : ''}>${c.ar}</option>`).join('')}
            </select>
          </div>

          <div class="form-group">
            <label class="form-label">دار النشر</label>
            <input type="text" id="fm-publisher" class="form-control" list="fair-pubs-list" value="${escapeHtml(item.publisher || '')}" placeholder="مثال: دار الشروق">
            <datalist id="fair-pubs-list">
              ${config.publishers.map(p => `<option value="${escapeHtml(p.name)}">`).join('')}
            </datalist>
          </div>

          <div class="form-group">
            <label class="form-label">القاعة</label>
            <select id="fm-hall" class="form-control">
              ${HALL_OPTIONS.map(h => `<option value="${h.id}" ${item.hall === h.id ? 'selected' : ''}>${h.label}</option>`).join('')}
            </select>
          </div>

          <div class="form-group">
            <label class="form-label">رقم الجناح</label>
            <input type="text" id="fm-booth" class="form-control" value="${escapeHtml(item.booth || '')}" placeholder="مثال: B14">
          </div>

          <div class="form-group">
            <label class="form-label">السعر التقديري (ج.م)</label>
            <input type="number" id="fm-est-price" class="form-control" min="0" value="${item.estimatedPrice || ''}">
          </div>

          <div class="form-group">
            <label class="form-label">الأولوية</label>
            <select id="fm-priority" class="form-control">
              <option value="high" ${item.priority === 'high' ? 'selected' : ''}>أولوية قصوى 🔥</option>
              <option value="medium" ${item.priority === 'medium' ? 'selected' : ''}>مهم ⭐</option>
              <option value="low" ${item.priority === 'low' ? 'selected' : ''}>اختياري</option>
            </select>
          </div>

          <div class="form-group">
            <label class="form-label">الحالة</label>
            <select id="fm-status" class="form-control">
              <option value="pending" ${item.status === 'pending' ? 'selected' : ''}>متبقي للشراء</option>
              <option value="purchased" ${item.status === 'purchased' ? 'selected' : ''}>تم الشراء ✓</option>
              <option value="out_of_stock" ${item.status === 'out_of_stock' ? 'selected' : ''}>نفد من الدار</option>
              <option value="postponed" ${item.status === 'postponed' ? 'selected' : ''}>مؤجل</option>
            </select>
          </div>

          <div class="form-group" style="grid-column: span 2;">
            <label class="form-label">ملاحظات</label>
            <input type="text" id="fm-notes" class="form-control" value="${escapeHtml(item.notes || '')}" placeholder="مثال: طبعة خاصة / خصم">
          </div>
        </div>

        <div style="display: flex; justify-content: flex-end; gap: var(--space-sm); margin-top: var(--space-md);">
          <button class="btn btn-sm btn-secondary" id="btn-cancel-fair-modal">إلغاء</button>
          <button class="btn btn-sm btn-primary" id="btn-save-fair-modal">💾 حفظ في الخطة</button>
        </div>
      </div>
    </div>
  `;

  const close = () => { modalMount.innerHTML = ''; };
  modalMount.querySelector('#btn-close-fair-modal').addEventListener('click', close);
  modalMount.querySelector('#btn-cancel-fair-modal').addEventListener('click', close);

  // Live duplicate check against existing library
  const titleInput = modalMount.querySelector('#fm-title');
  const dupBox = modalMount.querySelector('#fair-dup-warning');
  const checkDup = () => {
    const match = findDuplicateInLibrary(titleInput.value, libraryTitleMap);
    if (match) {
      dupBox.style.display = 'block';
      dupBox.innerHTML = `⚠️ تنبيه: كتاب مشابه موجود بالفعل في مكتبتك بعنوان <strong>"${escapeHtml(match.title)}"</strong>`;
    } else {
      dupBox.style.display = 'none';
    }
  };
  titleInput.addEventListener('input', checkDup);
  checkDup();

  // Auto-fill hall & booth if publisher matches saved directory
  const pubInput = modalMount.querySelector('#fm-publisher');
  pubInput.addEventListener('change', () => {
    const found = config.publishers.find(p => normalizeSearch(p.name) === normalizeSearch(pubInput.value));
    if (found) {
      if (found.hall) modalMount.querySelector('#fm-hall').value = found.hall;
      if (found.booth) modalMount.querySelector('#fm-booth').value = found.booth;
    }
  });

  // Save item
  modalMount.querySelector('#btn-save-fair-modal').addEventListener('click', async () => {
    const titleVal = titleInput.value.trim();
    if (!titleVal) {
      alert('يرجى إدخال اسم الكتاب');
      return;
    }

    const updated = {
      ...item,
      title: titleVal,
      author: modalMount.querySelector('#fm-author').value.trim(),
      category: modalMount.querySelector('#fm-category').value,
      publisher: pubInput.value.trim(),
      hall: modalMount.querySelector('#fm-hall').value,
      booth: modalMount.querySelector('#fm-booth').value.trim(),
      estimatedPrice: parseFloat(modalMount.querySelector('#fm-est-price').value) || 0,
      priority: modalMount.querySelector('#fm-priority').value,
      status: modalMount.querySelector('#fm-status').value,
      notes: modalMount.querySelector('#fm-notes').value.trim()
    };

    await saveBookFairItem(updated);
    close();
    renderBookFairView(container, navigateTo);
  });
}

function openModalShell(modalMount, { title, bodyHtml, saveLabel = '💾 حفظ', onSave }) {
  if (!modalMount) return;
  modalMount.innerHTML = `
    <div class="fair-modal-backdrop" style="position: fixed; inset: 0; background: rgba(0,0,0,0.65); z-index: 120; display: flex; align-items: center; justify-content: center; padding: var(--space-md);">
      <div class="stat-card" style="width: 100%; max-width: 460px; max-height: 90vh; overflow-y: auto; padding: var(--space-lg); background: var(--bg-surface-elevated, var(--bg-surface));">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: var(--space-md);">
          <h3 style="margin: 0; color: var(--accent-gold);">${title}</h3>
          <button class="btn btn-sm btn-icon" id="btn-close-shell-modal">✕</button>
        </div>
        <div>${bodyHtml}</div>
        <div style="display: flex; justify-content: flex-end; gap: var(--space-sm); margin-top: var(--space-md);">
          <button class="btn btn-sm btn-secondary" id="btn-cancel-shell-modal">إلغاء</button>
          <button class="btn btn-sm btn-primary" id="btn-save-shell-modal">${saveLabel}</button>
        </div>
      </div>
    </div>
  `;
  const close = () => { modalMount.innerHTML = ''; };
  modalMount.querySelector('#btn-close-shell-modal').addEventListener('click', close);
  modalMount.querySelector('#btn-cancel-shell-modal').addEventListener('click', close);
  modalMount.querySelector('.fair-modal-backdrop').addEventListener('click', (e) => {
    if (e.target.classList.contains('fair-modal-backdrop')) close();
  });
  modalMount.querySelector('#btn-save-shell-modal').addEventListener('click', () => onSave(close, modalMount));
}

function openFairSettingsModal(ctx) {
  const { container, navigateTo, config } = ctx;
  const modalMount = container.querySelector('#fair-modal-mount');
  openModalShell(modalMount, {
    title: '⚙️ إعدادات المعرض والميزانية',
    bodyHtml: `
      <div style="display: flex; flex-direction: column; gap: var(--space-sm);">
        <div class="form-group">
          <label class="form-label">اسم الدورة / السنة</label>
          <input type="text" id="fs-edition" class="form-control" value="${escapeHtml(config.edition)}">
        </div>
        <div class="form-group">
          <label class="form-label">الميزانية المحددة (جنيه مصري - ج.م)</label>
          <input type="number" id="fs-budget" class="form-control" min="0" step="50" value="${config.budget}">
        </div>
      </div>
    `,
    onSave: async (close, root) => {
      const edition = root.querySelector('#fs-edition').value.trim();
      const budget = parseFloat(root.querySelector('#fs-budget').value);
      if (edition) config.edition = edition;
      if (!isNaN(budget) && budget >= 0) config.budget = budget;
      await setSetting('bookFairConfig', config);
      close();
      renderBookFairView(container, navigateTo);
    }
  });
}

function openPurchaseModal(ctx, item) {
  const { container, navigateTo, config } = ctx;
  const modalMount = container.querySelector('#fair-modal-mount');
  const defaultPrice = item.actualPrice ?? item.estimatedPrice ?? '';
  openModalShell(modalMount, {
    title: '✓ تأكيد شراء الكتاب',
    saveLabel: '✓ تأكيد الشراء',
    bodyHtml: `
      <div style="display: flex; flex-direction: column; gap: var(--space-sm);">
        <div style="font-weight: 700; color: var(--text-primary);">${escapeHtml(item.title)}</div>
        <div class="form-group">
          <label class="form-label">السعر الفعلي المدفوع (ج.م)</label>
          <input type="number" id="pm-price" class="form-control" min="0" value="${defaultPrice}" placeholder="أدخل السعر بالجنيه">
        </div>
        <div class="form-group">
          <label class="form-label">ملاحظات الشراء (مثال: خصم 20%)</label>
          <input type="text" id="pm-notes" class="form-control" value="${escapeHtml(item.notes || '')}">
        </div>
        <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; font-size: 0.88rem; margin-top: 4px;">
          <input type="checkbox" id="pm-migrate" style="width: 17px; height: 17px;">
          <span>ترحيل الكتاب إلى مكتبتي الرئيسية مباشرة بعد التأكيد</span>
        </label>
      </div>
    `,
    onSave: async (close, root) => {
      const actual = parseFloat(root.querySelector('#pm-price').value);
      item.status = 'purchased';
      if (!isNaN(actual)) item.actualPrice = actual;
      item.notes = root.querySelector('#pm-notes').value.trim();
      const shouldMigrate = root.querySelector('#pm-migrate').checked && !item.migratedToLibrary;
      if (shouldMigrate) {
        await saveBook(buildLibraryBookFromFairItem(item, config.edition));
        item.migratedToLibrary = true;
      }
      await saveBookFairItem(item);
      close();
      renderBookFairView(container, navigateTo);
    }
  });
}

function attachPublisherSubEvents(ctx) {
  const { container, navigateTo, config } = ctx;
  const rerender = () => renderBookFairView(container, navigateTo);

  container.querySelector('#pub-search-input')?.addEventListener('input', (e) => {
    pubSearchQuery = e.target.value;
    pubDisplayLimit = 60;
    const mount = container.querySelector('#fair-subtab-content');
    if (mount) {
      mount.innerHTML = renderPublishersSubTab(config.publishers);
      attachPublisherSubEvents(ctx);
      const inp = container.querySelector('#pub-search-input');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }
  });
  container.querySelector('#btn-add-publisher')?.addEventListener('click', () => openPublisherModal(ctx, null));
  container.querySelector('#btn-import-publishers-file')?.addEventListener('click', () => openImportPublishersModal(ctx));
  container.querySelector('#btn-export-publishers-csv')?.addEventListener('click', () => {
    const csvStr = exportPublishersToCSV(config.publishers);
    downloadFile(csvStr, `cairo-book-fair-publishers-${new Date().toISOString().split('T')[0]}.csv`, 'text/csv;charset=utf-8');
  });
  container.querySelector('#btn-clear-publishers')?.addEventListener('click', async () => {
    if (confirm(`هل تريد مسح جميع دور النشر المسجلة (${config.publishers.length})؟`)) {
      config.publishers = [];
      pubCatFilter = 'all';
      pubSearchQuery = '';
      await setSetting('bookFairConfig', config);
      rerender();
    }
  });
  container.querySelectorAll('[data-pubcat]').forEach(chip => {
    chip.addEventListener('click', () => {
      pubCatFilter = chip.dataset.pubcat;
      pubDisplayLimit = 60;
      rerender();
    });
  });
  container.querySelector('#pub-hall-filter')?.addEventListener('change', (e) => {
    pubHallFilter = e.target.value;
    pubDisplayLimit = 60;
    rerender();
  });
  container.querySelector('#btn-load-more-pubs')?.addEventListener('click', () => {
    pubDisplayLimit += 60;
    rerender();
  });
  container.querySelectorAll('.btn-toggle-featured-pub').forEach(btn => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.idx);
      if (config.publishers[idx]) {
        config.publishers[idx].isFeatured = !config.publishers[idx].isFeatured;
        await setSetting('bookFairConfig', config);
        rerender();
      }
    });
  });
  container.querySelectorAll('.btn-edit-publisher').forEach(btn => {
    btn.addEventListener('click', () => openPublisherModal(ctx, Number(btn.dataset.idx)));
  });
  container.querySelectorAll('.btn-del-publisher').forEach(btn => {
    btn.addEventListener('click', async () => {
      config.publishers.splice(Number(btn.dataset.idx), 1);
      await setSetting('bookFairConfig', config);
      rerender();
    });
  });
}

function openPublisherModal(ctx, editIdx) {
  const { container, navigateTo, config } = ctx;
  const modalMount = container.querySelector('#fair-modal-mount');
  const existing = editIdx !== null ? config.publishers[editIdx] : null;
  const pub = existing || { name: '', hall: 'hall_1', booth: '', category: 'egyptian', notes: '' };
  const currentCat = pub.category || classifyPublisher(pub.name, pub.notes);

  openModalShell(modalMount, {
    title: existing ? '✏️ تعديل دار نشر' : '🏢 إضافة دار نشر للدليل',
    bodyHtml: `
      <div style="display: flex; flex-direction: column; gap: var(--space-sm);">
        <div class="form-group">
          <label class="form-label">اسم دار النشر *</label>
          <input type="text" id="pub-name" class="form-control" value="${escapeHtml(pub.name)}" placeholder="مثال: دار الشروق">
        </div>
        <div class="form-group">
          <label class="form-label">التصنيف</label>
          <select id="pub-category" class="form-control">
            ${PUBLISHER_CATEGORIES.map(c => `<option value="${c.id}" ${currentCat === c.id ? 'selected' : ''}>${c.label}</option>`).join('')}
          </select>
        </div>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-sm);">
          <div class="form-group">
            <label class="form-label">القاعة</label>
            <select id="pub-hall" class="form-control">
              ${HALL_OPTIONS.map(h => `<option value="${h.id}" ${pub.hall === h.id ? 'selected' : ''}>${h.label}</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">رقم الجناح</label>
            <input type="text" id="pub-booth" class="form-control" value="${escapeHtml(pub.booth || '')}" placeholder="مثال: B14">
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">ملاحظات (مثال: خصومات، إصدارات مميزة)</label>
          <input type="text" id="pub-notes" class="form-control" value="${escapeHtml(pub.notes || '')}">
        </div>
      </div>
    `,
    onSave: async (close, root) => {
      const name = root.querySelector('#pub-name').value.trim();
      if (!name) {
        alert('يرجى إدخال اسم دار النشر');
        return;
      }
      const nextPub = {
        name,
        category: root.querySelector('#pub-category').value,
        hall: root.querySelector('#pub-hall').value,
        booth: root.querySelector('#pub-booth').value.trim(),
        notes: root.querySelector('#pub-notes').value.trim()
      };
      if (editIdx !== null) config.publishers[editIdx] = nextPub;
      else config.publishers.push(nextPub);
      await setSetting('bookFairConfig', config);
      close();
      renderBookFairView(container, navigateTo);
    }
  });
}

function openImportPublishersModal(ctx) {
  const { container, navigateTo, config } = ctx;
  const modalMount = container.querySelector('#fair-modal-mount');
  if (!modalMount) return;

  let parsedList = [];

  modalMount.innerHTML = `
    <div class="fair-modal-backdrop" style="position: fixed; inset: 0; background: rgba(0,0,0,0.68); z-index: 120; display: flex; align-items: center; justify-content: center; padding: var(--space-md);">
      <div class="stat-card" style="width: 100%; max-width: 680px; max-height: 92vh; overflow-y: auto; padding: var(--space-lg); background: var(--bg-surface-elevated, var(--bg-surface));">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: var(--space-md);">
          <h3 style="margin: 0; color: var(--accent-gold);">📥 استيراد وتصنيف دليل دور النشر تلقائياً</h3>
          <button class="btn btn-sm btn-icon" id="btn-close-imp-modal">✕</button>
        </div>

        <p style="font-size: 0.85rem; color: var(--text-secondary); margin: 0 0 var(--space-md) 0;">
          ارفع ملف دليل دور النشر الرسمي للمعرض (<strong>PDF متعدد الأعمدة</strong> أو <strong>CSV / TXT</strong>) أو الصق القائمة كنص، وسيتم قراءة الدور وتصنيفها تلقائياً إلى (مصرية، عربية، أجنبية، إسلامية وتراثية، أطفال، مؤسسات).
        </p>

        <div style="display: flex; gap: var(--space-sm); flex-wrap: wrap; align-items: center; margin-bottom: var(--space-md);">
          <label class="btn btn-sm btn-brass" style="cursor: pointer;">
            📄 اختيار ملف PDF أو CSV
            <input type="file" id="imp-pub-file" accept=".pdf,.csv,.txt" style="display: none;">
          </label>
          <span id="imp-pub-status" style="font-size: 0.82rem; color: var(--text-muted);"></span>
        </div>

        <div class="form-group" style="margin-bottom: var(--space-md);">
          <label class="form-label">أو الصق قائمة دور النشر هنا مباشرة (اختياري):</label>
          <textarea id="imp-pub-textarea" class="form-control" rows="3" placeholder="مثال: دار الشروق | مصر | قاعة 2 | B14"></textarea>
          <button class="btn btn-sm btn-secondary" id="btn-parse-pasted-pubs" style="margin-top: 6px;">🔍 تحليل النص الملصق</button>
        </div>

        <div id="imp-pub-preview" style="display: none; border-top: 1px solid var(--border-color); padding-top: var(--space-md);">
          <div id="imp-pub-summary" style="display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: var(--space-sm);"></div>
          <div style="max-height: 220px; overflow-y: auto; border: 1px solid var(--border-color); border-radius: 6px; margin-bottom: var(--space-md);">
            <table style="width: 100%; border-collapse: collapse; font-size: 0.8rem;">
              <thead>
                <tr style="background: rgba(255,255,255,0.05); text-align: start;">
                  <th style="padding: 6px 8px;">اسم الدار</th>
                  <th style="padding: 6px 8px;">التصنيف التلقائي</th>
                  <th style="padding: 6px 8px;">القاعة / الجناح</th>
                </tr>
              </thead>
              <tbody id="imp-pub-tbody"></tbody>
            </table>
          </div>

          <label style="display: flex; align-items: center; gap: 8px; font-size: 0.85rem; margin-bottom: var(--space-md); cursor: pointer;">
            <input type="checkbox" id="imp-pub-replace" style="width: 16px; height: 16px;">
            <span>استبدال القائمة الحالية بالكامل (عند عدم التحديد سيتم الدمج وتجاهل المكرر)</span>
          </label>
        </div>

        <div style="display: flex; justify-content: flex-end; gap: var(--space-sm);">
          <button class="btn btn-sm btn-secondary" id="btn-cancel-imp-modal">إلغاء</button>
          <button class="btn btn-sm btn-primary" id="btn-confirm-imp-pubs" disabled>💾 استيراد وحفظ الكل</button>
        </div>
      </div>
    </div>
  `;

  const close = () => { modalMount.innerHTML = ''; };
  modalMount.querySelector('#btn-close-imp-modal').addEventListener('click', close);
  modalMount.querySelector('#btn-cancel-imp-modal').addEventListener('click', close);

  const statusEl = modalMount.querySelector('#imp-pub-status');
  const previewEl = modalMount.querySelector('#imp-pub-preview');
  const summaryEl = modalMount.querySelector('#imp-pub-summary');
  const tbodyEl = modalMount.querySelector('#imp-pub-tbody');
  const confirmBtn = modalMount.querySelector('#btn-confirm-imp-pubs');

  const showParsedPreview = (items) => {
    parsedList = items;
    if (items.length === 0) {
      previewEl.style.display = 'none';
      confirmBtn.disabled = true;
      statusEl.textContent = '⚠️ لم يتم العثور على دور نشر واضحة في الملف.';
      return;
    }

    const counts = {};
    items.forEach(p => { counts[p.category] = (counts[p.category] || 0) + 1; });

    summaryEl.innerHTML = `
      <span class="badge badge-reading">الإجمالي: ${formatNumber(items.length)} دار</span>
      ${PUBLISHER_CATEGORIES.filter(c => counts[c.id]).map(c => `
        <span class="badge" style="color: ${c.color}; border: 1px solid ${c.color}50;">${c.label}: ${formatNumber(counts[c.id])}</span>
      `).join('')}
    `;

    tbodyEl.innerHTML = items.slice(0, 40).map(p => {
      const catMeta = getPublisherCategoryMeta(p.category);
      const hallLabel = HALL_OPTIONS.find(h => h.id === p.hall)?.label || '';
      return `
        <tr style="border-top: 1px solid var(--border-color-subtle);">
          <td style="padding: 6px 8px; font-weight: 600;">${escapeHtml(p.name)}</td>
          <td style="padding: 6px 8px; color: ${catMeta.color};">${catMeta.label}</td>
          <td style="padding: 6px 8px;">${escapeHtml(hallLabel)} ${p.booth ? `(${escapeHtml(p.booth)})` : ''}</td>
        </tr>
      `;
    }).join('') + (items.length > 40 ? `<tr><td colspan="3" style="padding: 6px 8px; text-align: center; color: var(--text-muted);">... و ${formatNumber(items.length - 40)} دار أخرى</td></tr>` : '');

    previewEl.style.display = 'block';
    confirmBtn.disabled = false;
    statusEl.textContent = `✅ جاهز للاستيراد (${formatNumber(items.length)} دار نشر)`;
  };

  modalMount.querySelector('#imp-pub-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    confirmBtn.disabled = true;
    try {
      if (file.name.toLowerCase().endsWith('.pdf')) {
        statusEl.textContent = '⏳ جاري تحميل محرك قراءة الـ PDF...';
        const items = await parsePublishersFromPdf(file, (cur, tot) => {
          statusEl.textContent = `⏳ جاري قراءة الأعمدة: صفحة ${formatNumber(cur)} من ${formatNumber(tot)}...`;
        });
        showParsedPreview(items);
      } else {
        const text = await file.text();
        showParsedPreview(parsePublishersFromText(text));
      }
    } catch (err) {
      statusEl.textContent = `❌ ${err.message || err}`;
    }
  });

  modalMount.querySelector('#btn-parse-pasted-pubs').addEventListener('click', () => {
    const txt = modalMount.querySelector('#imp-pub-textarea').value;
    showParsedPreview(parsePublishersFromText(txt));
  });

  confirmBtn.addEventListener('click', async () => {
    if (parsedList.length === 0) return;
    const replaceAll = modalMount.querySelector('#imp-pub-replace').checked;
    if (replaceAll) {
      config.publishers = parsedList;
    } else {
      const existingSet = new Set(config.publishers.map(p => normalizeSearch(p.name)));
      for (const p of parsedList) {
        if (!existingSet.has(normalizeSearch(p.name))) {
          config.publishers.push(p);
          existingSet.add(normalizeSearch(p.name));
        }
      }
    }
    await setSetting('bookFairConfig', config);
    close();
    renderBookFairView(container, navigateTo);
  });
}

function openEventModal(ctx, editIdx) {
  const { container, navigateTo, config } = ctx;
  const modalMount = container.querySelector('#fair-modal-mount');
  const existing = editIdx !== null ? config.events[editIdx] : null;
  const ev = existing || { title: '', datetime: '', location: '', done: false };

  openModalShell(modalMount, {
    title: existing ? '✏️ تعديل فعالية / توقيع' : '📅 إضافة فعالية أو حفل توقيع',
    bodyHtml: `
      <div style="display: flex; flex-direction: column; gap: var(--space-sm);">
        <div class="form-group">
          <label class="form-label">عنوان الندوة أو حفل التوقيع *</label>
          <input type="text" id="ev-title" class="form-control" value="${escapeHtml(ev.title)}" placeholder="مثال: حفل توقيع رواية جديدة">
        </div>
        <div class="form-group">
          <label class="form-label">اليوم والساعة</label>
          <input type="text" id="ev-datetime" class="form-control" value="${escapeHtml(ev.datetime || '')}" placeholder="مثال: الجمعة 4 عصراً">
        </div>
        <div class="form-group">
          <label class="form-label">المكان / القاعة / الجناح</label>
          <input type="text" id="ev-location" class="form-control" value="${escapeHtml(ev.location || '')}" placeholder="مثال: قاعة الندوات الرئيسية">
        </div>
      </div>
    `,
    onSave: async (close, root) => {
      const title = root.querySelector('#ev-title').value.trim();
      if (!title) {
        alert('يرجى إدخال عنوان الفعالية');
        return;
      }
      const nextEv = {
        ...ev,
        title,
        datetime: root.querySelector('#ev-datetime').value.trim(),
        location: root.querySelector('#ev-location').value.trim()
      };
      if (editIdx !== null) config.events[editIdx] = nextEv;
      else config.events.push(nextEv);
      await setSetting('bookFairConfig', config);
      close();
      renderBookFairView(container, navigateTo);
    }
  });
}

// ---------------- HELPERS ---------------- //

function filterFairItems(items) {
  return items.filter(item => {
    if (statusFilter === 'high' && item.priority !== 'high') return false;
    if (statusFilter === 'out_of_stock' && item.status !== 'out_of_stock' && item.status !== 'postponed') return false;
    if ((statusFilter === 'pending' || statusFilter === 'purchased') && item.status !== statusFilter) return false;

    if (searchQuery.trim()) {
      const q = normalizeSearch(searchQuery);
      const hay = normalizeSearch(`${item.title} ${item.author || ''} ${item.publisher || ''}`);
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function buildLibraryLookup(books) {
  const map = new Map();
  books.forEach(b => {
    const norm = normalizeSearch(b.title);
    if (norm) map.set(norm, b);
  });
  return map;
}

function findDuplicateInLibrary(title, libraryTitleMap) {
  const norm = normalizeSearch(title);
  if (!norm || norm.length < 3) return null;
  if (libraryTitleMap.has(norm)) return libraryTitleMap.get(norm);
  for (const [key, book] of libraryTitleMap.entries()) {
    if (key.includes(norm) || norm.includes(key)) {
      return book;
    }
  }
  return null;
}

function buildLibraryBookFromFairItem(item, edition) {
  const book = createEmptyBook();
  book.title = item.title;
  book.authors = item.author ? [item.author] : [];
  book.publisher = item.publisher || '';
  book.category = item.category || 'arabic_literature';
  book.language = /[\u0600-\u06FF]/.test(item.title) ? 'ar' : 'en';
  book.purchasePrice = Number(item.actualPrice ?? item.estimatedPrice) || null;
  book.currency = 'EGP';
  book.purchaseDate = new Date().toISOString().split('T')[0];
  book.notes = [item.notes, `مقتنيات ${edition}`].filter(Boolean).join(' • ');
  return book;
}

function printFairChecklist(items, config) {
  const win = window.open('', '_blank', 'width=800,height=900');
  if (!win) {
    alert('يرجى السماح بالنوافذ المنبثقة لطباعة القائمة');
    return;
  }
  const rows = items.map((i, idx) => `
    <tr>
      <td>${idx + 1}</td>
      <td>${escapeHtml(i.title)}</td>
      <td>${escapeHtml(i.publisher || '-')}</td>
      <td>${escapeHtml(HALL_OPTIONS.find(h => h.id === i.hall)?.label || '-')} ${i.booth ? `(${escapeHtml(i.booth)})` : ''}</td>
      <td>${i.estimatedPrice ? `${i.estimatedPrice} ج.م` : '-'}</td>
      <td>${i.status === 'purchased' ? '✓' : '☐'}</td>
    </tr>
  `).join('');

  win.document.write(`
    <!DOCTYPE html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="utf-8">
      <title>${escapeHtml(config.edition)}</title>
      <style>
        body { font-family: Tahoma, Arial, sans-serif; padding: 20px; }
        h2 { margin-bottom: 6px; }
        table { width: 100%; border-collapse: collapse; margin-top: 14px; font-size: 13px; }
        th, td { border: 1px solid #ccc; padding: 8px; text-align: right; }
        th { background: #f4f1ea; }
      </style>
    </head>
    <body>
      <h2>🎪 ${escapeHtml(config.edition)}</h2>
      <p>الميزانية: ${config.budget} ج.م • عدد الكتب: ${items.length}</p>
      <table>
        <thead>
          <tr><th>#</th><th>الكتاب</th><th>دار النشر</th><th>القاعة / الجناح</th><th>السعر</th><th>تم</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
      <script>window.print();</script>
    </body>
    </html>
  `);
  win.document.close();
}

function escapeHtml(str) {
  if (!str) return '';
  return str.toString()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
