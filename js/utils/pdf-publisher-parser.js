/**
 * pdf-publisher-parser.js - Parses multi-column Cairo Book Fair publisher PDFs,
 * CSVs, or pasted text, reconstructs rows/columns via X/Y coordinates,
 * and automatically classifies publishers (Egyptian, Arab, Foreign, Islamic, Children, Academic, Other).
 */

export const PUBLISHER_CATEGORIES = [
  { id: 'egyptian', label: 'دور نشر مصرية 🇪🇬', color: '#22c55e' },
  { id: 'arab', label: 'دور نشر عربية 🌍', color: '#3b82f6' },
  { id: 'foreign', label: 'دور نشر أجنبية 🌐', color: '#a855f7' },
  { id: 'islamic', label: 'إسلامية وتراثية 🕌', color: '#c59b27' },
  { id: 'children', label: 'أطفال وناشئة 🧸', color: '#f97316' },
  { id: 'academic', label: 'مؤسسات وجامعات 🏛️', color: '#06b6d4' },
  { id: 'other', label: 'تصنيفات أخرى 📚', color: '#94a3b8' }
];

const EGYPTIAN_KEYWORDS = [
  'مصر', 'القاهرة', 'الإسكندرية', 'الاسكندرية', 'الجيزة', 'الشروق', 'نهضة مصر',
  'مدبولي', 'المعارف', 'عصير الكتب', 'دون', 'الرواق', 'الكرمة', 'تنمية',
  'المحروسة', 'العربي للنشر', 'آفاق', 'افاق', 'صفصافة', 'تويا', 'بيت الياسمين',
  'ميريت', 'الأنجلو', 'الانجلو', 'هلا', 'كنوز', 'كيان', 'إبداع', 'ابداع',
  'سما', 'المصرية اللبنانية', 'الكتب خان', 'بتانة', 'اكتب', 'كتوبيا', 'روافد',
  'ليلى', 'ببلومانيا', 'الدار المصرية', 'العين', 'أطياف', 'مكتبة مصر', 'الهلال',
  'أخبار اليوم', 'روز اليوسف', 'الأهرام', 'الاهرام', 'وعد', 'ملهمون مصر'
];

const ARAB_KEYWORDS = [
  'السعودية', 'الرياض', 'جدة', 'الإمارات', 'الامارات', 'دبي', 'الشارقة', 'أبوظبي',
  'لبنان', 'بيروت', 'الأردن', 'الاردن', 'عمان', 'سوريا', 'دمشق', 'المغرب',
  'الرباط', 'الدار البيضاء', 'تونس', 'الكويت', 'قطر', 'الدوحة', 'البحرين',
  'العراق', 'بغداد', 'فلسطين', 'السودان', 'اليمن', 'الجزائر', 'ليبيا',
  'الساقي', 'الآداب', 'الاداب', 'المركز الثقافي', 'الدار العربية', 'جداول',
  'مدارك', 'تكوين', 'المتوسط', 'جرير', 'العبيكان', 'الرافدين', 'أثر', 'اثر',
  'نوفل', 'هاشيت أنطوان', 'ذات السلاسل', 'مسكيلياني', 'تشكيل', 'رسم',
  'الأهلية', 'الاهلية', 'فضاءات', 'نينوى', 'ممدوح عدوان', 'جبل عمان',
  'كلمات الإمارات', 'الهدهد', 'قنديل', 'العربية للعلوم', 'الانتشار العربي',
  'رياض الريس', 'الفارابي', 'بيسان', 'المنهل', 'الشبكة العربية'
];

const ISLAMIC_KEYWORDS = [
  'تراث', 'إسلام', 'اسلام', 'حديث', 'عقيدة', 'تفسير', 'فقه', 'سنة', 'منهاج',
  'رشد', 'ابن حزم', 'ابن كثير', 'ابن الجوزي', 'الرسالة', 'السلام', 'الأزهر',
  'ازهر', 'الوقف', 'الصحوة', 'طوق النجاة', 'المعرفة', 'الكتب العلمية',
  'التقوى', 'العقيدة', 'التوحيد', 'الفكر', 'القلم', 'السلف', 'المحدث',
  'الإيمان', 'الايمان', 'البيان', 'المنار', 'الهدى', 'دار الحديث', 'مكتبة السنة'
];

const CHILDREN_KEYWORDS = [
  'أطفال', 'اطفال', 'ناشئة', 'براعم', 'سفير', 'أصالة', 'اصالة', 'كلمات',
  'طفل', 'قصص', 'تلوين', 'أجيال', 'اجيال', 'سنابل', 'روائع الطفل', 'فراشة'
];

const ACADEMIC_KEYWORDS = [
  'جامعة', 'مركز أبحاث', 'مركز ابحاث', 'مركز دراسات', 'وزارة', 'مجمع',
  'هيئة', 'الهيئة', 'مجلس', 'أكاديمية', 'اكاديمية', 'معهد', 'مكتبة الإسكندرية',
  'المركز القومي', 'الأعلى للثقافة', 'الوطني للترجمة', 'مؤسسة هنداوي'
];

const FOREIGN_COUNTRIES = [
  'uk', 'usa', 'france', 'germany', 'italy', 'spain', 'india', 'china', 'russia',
  'england', 'oxford', 'cambridge', 'penguin', 'pearson', 'macmillan', 'bloomsbury',
  'hachette', 'mcgraw', 'springer', 'wiley', 'harpercollins', 'scholastic',
  'إنجلترا', 'انجلترا', 'أمريكا', 'امريكا', 'فرنسا', 'ألمانيا', 'المانيا',
  'إيطاليا', 'ايطاليا', 'روسيا', 'الهند', 'الصين', 'اليونان', 'تركيا', 'أجنبي', 'اجنبي'
];

export function getPublisherCategoryMeta(catId) {
  return PUBLISHER_CATEGORIES.find(c => c.id === catId) || PUBLISHER_CATEGORIES[PUBLISHER_CATEGORIES.length - 1];
}

export function classifyPublisher(name, extraContext = '') {
  const combined = `${name || ''} ${extraContext || ''}`.trim();
  const lower = combined.toLowerCase();

  // 1. Foreign check (mostly Latin letters or foreign country/brand keywords)
  if (FOREIGN_COUNTRIES.some(k => lower.includes(k))) return 'foreign';
  const arabicChars = (name.match(/[\u0600-\u06FF]/g) || []).length;
  const latinChars = (name.match(/[A-Za-z]/g) || []).length;
  if (latinChars > 3 && arabicChars === 0) return 'foreign';

  // 2. Specialized categories
  if (CHILDREN_KEYWORDS.some(k => combined.includes(k))) return 'children';
  if (ISLAMIC_KEYWORDS.some(k => combined.includes(k))) return 'islamic';
  if (ACADEMIC_KEYWORDS.some(k => combined.includes(k))) return 'academic';

  // 3. Geographic (Egyptian vs Arab)
  if (EGYPTIAN_KEYWORDS.some(k => combined.includes(k))) return 'egyptian';
  if (ARAB_KEYWORDS.some(k => combined.includes(k))) return 'arab';

  return 'other';
}

let pdfJsPromise = null;

async function loadPdfJs() {
  if (window.pdfjsLib) return window.pdfjsLib;
  if (pdfJsPromise) return pdfJsPromise;

  pdfJsPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
    script.onload = () => {
      if (window.pdfjsLib) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc =
          'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
        resolve(window.pdfjsLib);
      } else {
        reject(new Error('تعذر تهيئة مكتبة قراءة الـ PDF'));
      }
    };
    script.onerror = () => reject(new Error('تعذر تحميل مكتبة قراءة الـ PDF (تحقق من الاتصال بالإنترنت أو استخدم ملف CSV/نص)'));
    document.head.appendChild(script);
  });

  return pdfJsPromise;
}

/**
 * Reconstructs rows from PDF text items using Y/X coordinates to handle multi-column layouts.
 */
export async function parsePublishersFromPdf(file, onProgress = null) {
  const pdfjsLib = await loadPdfJs();
  const buffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
  const totalPages = pdf.numPages;
  const allRows = [];

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    if (onProgress) onProgress(pageNum, totalPages);
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();

    // Group items by Y coordinate (tolerance 5px)
    const yRows = [];
    for (const item of content.items) {
      const str = (item.str || '').trim();
      if (!str) continue;
      const x = item.transform[4];
      const y = item.transform[5];

      let row = yRows.find(r => Math.abs(r.y - y) <= 5);
      if (!row) {
        row = { y, items: [] };
        yRows.push(row);
      }
      row.items.push({ str, x, width: item.width || 0 });
    }

    // Sort rows top-to-bottom
    yRows.sort((a, b) => b.y - a.y);

    for (const row of yRows) {
      // Sort items right-to-left (Arabic PDF reading order)
      row.items.sort((a, b) => b.x - a.x);

      // Group items into columns by horizontal gaps (> 16px)
      const cols = [];
      let currentCol = [];
      for (let i = 0; i < row.items.length; i++) {
        const cur = row.items[i];
        if (currentCol.length === 0) {
          currentCol.push(cur);
        } else {
          const prev = currentCol[currentCol.length - 1];
          const gap = prev.x - (cur.x + cur.width);
          if (gap > 16) {
            cols.push(currentCol.map(c => c.str).join(' ').trim());
            currentCol = [cur];
          } else {
            currentCol.push(cur);
          }
        }
      }
      if (currentCol.length > 0) {
        cols.push(currentCol.map(c => c.str).join(' ').trim());
      }

      if (cols.length > 0) {
        allRows.push(cols);
      }
    }
  }

  return extractPublishersFromRows(allRows);
}

export function parsePublishersFromText(text) {
  const lines = (text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const rows = lines.map(line => {
    if (line.includes('\t')) return line.split('\t').map(s => s.trim()).filter(Boolean);
    if (line.includes(',')) return line.split(',').map(s => s.replace(/^"|"$/g, '').trim()).filter(Boolean);
    if (line.includes('|')) return line.split('|').map(s => s.trim()).filter(Boolean);
    return line.split(/\s{2,}/).map(s => s.trim()).filter(Boolean);
  });
  return extractPublishersFromRows(rows);
}

function extractPublishersFromRows(rows) {
  const publishers = [];
  const seenNames = new Set();

  const HEADER_STOPWORDS = [
    'اسم الدار', 'دار النشر', 'القاعة', 'الجناح', 'الدولة', 'التصنيف',
    'مسلسل', 'الناشر', 'publisher', 'hall', 'booth', 'country', 'صفحة'
  ];

  for (const cols of rows) {
    const joined = cols.join(' ').trim();
    if (!joined || joined.length < 3) continue;

    const lowerJoined = joined.toLowerCase();
    if (HEADER_STOPWORDS.some(h => lowerJoined.includes(h)) && cols.length <= 6) continue;
    // Skip pure numbers (page numbers / row indices)
    if (/^\d+$/.test(joined)) continue;

    // Extract Hall (قاعة 1..5 or standalone 1..5 in a hall column)
    let hall = 'unassigned';
    let booth = '';
    let extraContext = [];
    const nameCandidates = [];

    for (const cell of cols) {
      const clean = cell.trim();
      if (!clean) continue;

      // Skip serial numbers at start like "1" or "123"
      if (/^\d{1,4}$/.test(clean)) {
        if (hall === 'unassigned' && ['1', '2', '3', '4', '5', '6'].includes(clean) && nameCandidates.length > 0) {
          hall = `hall_${clean}`;
        }
        continue;
      }

      // Hall pattern: قاعة 1..6 or Hall 1..6
      const hallMatch = clean.match(/(?:قاعة|صالة|hall)\s*([1-6])/i);
      if (hallMatch) {
        hall = `hall_${hallMatch[1]}`;
        continue;
      }

      // Booth pattern: A12, B 14, C3, ج B12
      const boothMatch = clean.match(/^(?:جناح\s*)?([A-Za-z]\s*\d{1,3})$/i);
      if (boothMatch) {
        booth = boothMatch[1].replace(/\s+/g, '').toUpperCase();
        continue;
      }

      // Standalone country name cell
      if (clean.length <= 16 && (EGYPTIAN_KEYWORDS.includes(clean) || ARAB_KEYWORDS.includes(clean) || FOREIGN_COUNTRIES.includes(clean.toLowerCase()))) {
        extraContext.push(clean);
        continue;
      }

      nameCandidates.push(clean);
    }

    // Pick longest meaningful candidate as publisher name
    let name = nameCandidates.sort((a, b) => b.length - a.length)[0] || '';
    // Strip leading serial number if attached like "12- دار الشروق"
    name = name.replace(/^\d+[\s\-–.)]+/, '').trim();
    if (!name || name.length < 2) continue;

    // Also inspect inline booth/hall inside joined text if not yet found
    if (!booth) {
      const inlineBooth = joined.match(/\b([A-Za-z]\d{1,3})\b/);
      if (inlineBooth) booth = inlineBooth[1].toUpperCase();
    }

    const normKey = name.toLowerCase();
    if (seenNames.has(normKey)) continue;
    seenNames.add(normKey);

    const contextStr = extraContext.join(' ');
    const category = classifyPublisher(name, `${contextStr} ${joined}`);

    publishers.push({
      name,
      hall,
      booth,
      category,
      notes: contextStr ? `الدولة/المصدر: ${contextStr}` : ''
    });
  }

  return publishers;
}

export function exportPublishersToCSV(publishers) {
  const headers = ['اسم الدار', 'التصنيف', 'القاعة', 'الجناح', 'ملاحظات'];
  const hallNames = {
    hall_1: 'قاعة 1', hall_2: 'قاعة 2', hall_3: 'قاعة 3',
    hall_4: 'قاعة 4', hall_5: 'قاعة 5', hall_6: 'قاعة 6', unassigned: 'غير محدد'
  };
  const lines = [headers.join(',')];

  for (const p of publishers) {
    const catLabel = getPublisherCategoryMeta(p.category).label;
    const row = [
      p.name || '',
      catLabel,
      hallNames[p.hall] || p.hall || '',
      p.booth || '',
      p.notes || ''
    ].map(val => `"${String(val).replace(/"/g, '""')}"`);
    lines.push(row.join(','));
  }

  return '\uFEFF' + lines.join('\n');
}
