// جدول المحافظات والمناطق المعتمد لدى شركة الشحن، مع دوال التعرّف التلقائي وتنسيق العنوان الشامل
export interface ShippingZone {
  governorate: string;
  areas: string[];
}

export const SHIPPING_ZONES: ShippingZone[] = [
  {
    governorate: "القاهرة",
    areas: [
      "القاهرة",
      "مدينة نصر",
      "التجمع الاول",
      "التجمع الثالث",
      "التجمع الخامس",
      "القاهره الجديده",
      "الرحاب",
      "مدينتي",
      "الشروق",
      "بدر",
      "العبور",
      "مدينة السلام",
      "مصر الجديدة",
      "المطرية",
      "عين شمس",
      "المرج",
      "عزبة النخل",
      "حدائق القبة",
      "منشية الصدر",
      "العباسية",
      "الضاهر",
      "باب الشعرية",
      "الزاوية الحمراء",
      "العتبة",
      "رمسيس",
      "الموسكي",
      "شبرا مصر",
      "شبرا الخيمة",
      "التحرير",
      "وسط البلد",
      "جاردن سيتى",
      "السيدة زينب",
      "الملك الصالح",
      "مصر القديمة",
      "المنيل",
      "دار السلام",
      "المعادي",
      "طره البلد",
      "المعصرة",
      "وادي حوف",
      "حلوان",
      "15 مايو",
      "المقطم",
      "القطامية",
      "منشية ناصر",
      "جسر السويس",
      "المكتب",
      "غير موضح",
    ],
  },
  {
    governorate: "الجيزة",
    areas: [
      "الجيزة",
      "المهندسين",
      "الدقي",
      "الزمالك",
      "فيصل",
      "الهرم",
      "حدائق الاهرام",
      "الشيخ زايد",
      "6 اكتوبر",
      "امبابة",
      "الوارق",
      "بولاق الدكرور",
      "ارض اللواء",
      "المريوطيه",
      "شبرامنت",
      "المنيب",
      "كرداسه",
      "سقاره",
      "ابو النمرس",
      "الحوامدية",
      "البدرشين",
      "اوسيم",
      "البراجيل",
      "بشتيل",
      "طناش",
      "جزيرة محمد",
      "منشاة القناطر",
      "طريق مصر اسكندرية الصحراوي",
      "طريق الواحات",
    ],
  },
  {
    governorate: "الاسكندرية -داخلي",
    areas: [
      "سموحة",
      "سيدي جابر",
      "سيدي بشر",
      "ميامي",
      "ميامي الجديده",
      "محطة الرمل",
      "المنشية",
      "فيكتوريا",
      "لوران",
      "ستانلي",
      "جليم",
      "سابا باشا",
      "سان ستيفانو",
      "سبورتنج",
      "جناكليس",
      "رشدي",
      "كفر عبده",
      "زيزينيا",
      "الشاطبي",
      "الابراهيمية",
      "كامب شيزار",
      "محرم بيك",
      "باكوس",
      "فلمنج",
      "شدس",
      "بولكي",
      "بوكلي",
      "السيوف",
      "السيوف ترام",
      "العصافرة",
      "المندرة",
      "المنتزة",
      "المعمورة",
      "المعموره الشاطيء",
      "ابو قير",
      "المراغي",
      "الحضره",
      "خورشيد",
      "الازريطة",
      "الاقبال",
      "اللبان",
      "العوايد",
      "كوم الدكه",
      "كرموز",
      "الجمرك",
      "بحري",
      "راس التين",
      "الانفوشي",
      "المطار",
      "عزبه سعد",
      "محطه مصر",
      "محطه الرمل",
      "الفلكي",
      "الراس السودا",
      "العطارين",
    ],
  },
  {
    governorate: "القليوبية",
    areas: [
      "القليوبية",
      "بنها",
      "طوخ",
      "قها",
      "قليوب",
      "القناطر الخيرية",
      "شبين القناطر",
      "الخانكة",
      "الخصوص",
      "بهتيم",
      "كفر شكر",
      "باسوس",
    ],
  },
  {
    governorate: "المنوفية",
    areas: [
      "شبين الكوم - شرقي",
      "شبين الكوم قبلي",
      "منوف",
      "اشمون",
      "الباجور",
      "قويسنا",
      "بركة السبع",
      "تلا",
      "الشهداء",
      "سرس الليان",
      "مدينه السادات",
      "الخطاطبه",
      "كفر داود",
      "شنوان",
    ],
  },
  {
    governorate: "الغربية",
    areas: ["الغربية", "طنطا", "المحلة", "كفر الزيات", "زفتي", "سمنود", "سنطة", "بسيون", "قطور"],
  },
  {
    governorate: "الدقهلية",
    areas: [
      "الدقهلية",
      "المنصورة",
      "طلخا",
      "ميت غمر",
      "السنبلاوين",
      "دكرنس",
      "بلقاس",
      "اجا",
      "شربين",
      "المنزلة",
      "المطريه",
      "الجمالية",
      "منية النصر",
      "تمي الامديد",
      "ميت سلسيل",
      "بني عبيد",
      "جمصه",
      "نبروه",
    ],
  },
  {
    governorate: "كفر الشيخ",
    areas: ["كفرالشيخ", "دسوق", "بيلا", "الحامول", "قلين", "سيدي سالم", "فوه", "مطوبس", "الرياض"],
  },
  {
    governorate: "دمياط",
    areas: ["دمياط", "دمياط الجديدة", "راس البر", "فارسكور", "الزرقا", "الرواد", "البطيخ"],
  },
  {
    governorate: "بورسعيد",
    areas: ["بورسعيد", "بورفؤاد", "الشرق", "العرب", "الزهور", "ضواحي", "جنوب"],
  },
  {
    governorate: "الاسماعيلية",
    areas: [
      "الاسماعيلية",
      "الاسماعيلية الجديدة",
      "حي الشيخ زايد",
      "فايد",
      "التل الكبير",
      "القصاصين",
      "ابو سوير",
      "القنطرة غرب",
      "القنطرة شرق",
    ],
  },
  {
    governorate: "السويس",
    areas: ["السويس", "حي فيصل", "الاربعين", "الجناين", "العين السحنة", "راس غالب"],
  },
  {
    governorate: "شرم الشيخ",
    areas: ["شرم الشيخ", "دهب", "نويبع", "طابا", "سانت كاترين", "الطور", "راس سدر", "ابو رادس", "ابو زينم"],
  },
  {
    governorate: "الشرقية",
    areas: [
      "الشرقية",
      "الزقازيق",
      "العاشر من رمضان",
      "بلبيس",
      "منيا القمح",
      "فاقوس",
      "ابو كبير",
      "ابو حماد",
      "ديرب نجم",
      "الحسينية",
      "كفر صقر",
      "اولاد صقر",
      "مشتول السوق",
      "هيها",
      "القنايات",
      "الابراهيمية الشرقية",
    ],
  },
  {
    governorate: "البحيرة",
    areas: [
      "البحيرة",
      "دمنهور",
      "كفر الدوار",
      "ايتاي الباروي",
      "ابو حمص",
      "ابو المطامير",
      "حوش عيسي",
      "الدلنجات",
      "كوم حمادة",
      "رشيد",
      "ادكو",
      "المحمودية",
      "شبراخيت",
      "الرحمانية",
      "مركز بدر",
      "وادي النطرون",
      "النوبارية",
    ],
  },
  {
    governorate: "مرسي مطروح",
    areas: [
      "مرسى مطروح",
      "الساحل الشمالي",
      "مارينا",
      "سيدي عبد الرحمن",
      "الحمام",
      "الضبعة",
      "سيدي برني",
      "النجيله",
      "سيوه",
      "السلوم",
      "ابو تلات",
      "الكيلو 26",
      "اليكس ويست",
      "بعد الكيلو 21",
    ],
  },
  {
    governorate: "الفيوم",
    areas: ["الفيوم", "الفيوم الجديد", "سنورس", "ابشواي", "اطسا", "طماي"],
  },
  {
    governorate: "بني سويف",
    areas: ["بني سويف", "بني سويف الجديدة", "الواسطي", "ناصر", "الفشن"],
  },
  {
    governorate: "المنيا",
    areas: ["المنيا", "المنيا الجديدة", "مالوي", "سمالوط", "بني مزار", "مغاغا", "ابو قرقاص"],
  },
  {
    governorate: "اسيوط",
    areas: ["اسيوط", "أسيوط", "ديروط", "منفلوط", "القواصية", "ابانوب", "ابو تيج", "ساحل سليم", "الغانيم"],
  },
  {
    governorate: "سوهاج",
    areas: ["سوهاج", "اخميم", "جرجا", "طما", "جهينة", "البيلنة", "صقلته", "دارالسلام سوهاج"],
  },
  {
    governorate: "قنا",
    areas: ["قنا", "نجع حمادي", "قوص", "دشنا", "فرشوط", "ابو تشت", "الوقف", "نقادة", "قفط"],
  },
  {
    governorate: "الاقصر",
    areas: ["الاقصر", "ارمنت", "اسنا", "القرنة"],
  },
  {
    governorate: "اسوان",
    areas: ["اسوان", "أسوان", "ادفو", "كوم امبو", "دراو", "كلابشة"],
  },
  {
    governorate: "الوادي الجديد",
    areas: ["الوادي الجديد", "الخارجة", "الداخلة", "الفرافره"],
  },
  {
    governorate: "الغردقة",
    areas: ["الغردقة", "سفاجا", "القصير", "راس  غالب"],
  },
  {
    governorate: "العين السخنة",
    areas: ["العين السخنة", "السخنه"],
  },
  {
    governorate: "جنوب سيناء",
    areas: ["جنوب سيناء", "جنوب سينا"],
  },
  {
    governorate: "البحر الاحمر",
    areas: ["البحر الاحمر"],
  },
  {
    governorate: "الاسكندريه-ابيس",
    areas: ["ابيس", "ابيس الاولي", "ابيس التانيه", "ابيس التانيه ابيس العاشره", "ابيس السبعات", "كارفور سيتي سنتر", "الدائري", "ميروزا", "ال كيلو 21", "هيليوبليس الجديده"],
  },
  {
    governorate: "الاسكندريه-الصحراوى",
    areas: ["برج العرب", "العامريه", "مرغم", "عبد القادر", "الناصريه", "الكارته"],
  },
  {
    governorate: "الاسكندريه -العجمى",
    areas: ["العجمي", "البيطاش", "الهانوفيل", "الهنوفيل", "ابو يوسف", "الدخيله", "المكس", "القباري", "الورديان"],
  },
  {
    governorate: "شمال سيناء",
    areas: ["شمال سينا"],
  },
  {
    governorate: "بورسعيد داخلى",
    areas: ["الشرق", "العرب", "بورفؤاد", "الضواحى"],
  },
  {
    governorate: "القاهره مدن جديده",
    areas: ["التجمع الخامس", "التجمع الاول", "التجمع التالت", "الرحاب", "مدينتى", "الشروق", "العبور", "بدر", "المستقبل"],
  },
  {
    governorate: "الجيزه مدن جديده",
    areas: ["6اكتوبر", "الشيخ زايد"],
  },
];

// استبدال الحروف المتشابهة وتوحيد المسافات لمطابقة موثوقة للأسماء العربية
export function normalizeArabicZone(text: string): string {
  return text
    .trim()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[-_/\\،,|]+/g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

const ZONE_MAP = new Map(SHIPPING_ZONES.map((z) => [z.governorate, z.areas]));

export function areasForGovernorate(governorate: string): string[] {
  return ZONE_MAP.get(governorate) ?? [];
}

export function defaultAreaForGovernorate(governorate: string): string {
  const list = ZONE_MAP.get(governorate) ?? [];
  if (list.length === 0) return "";
  const normGov = normalizeArabicZone(governorate);
  const exact = list.find((a) => normalizeArabicZone(a) === normGov);
  return exact ?? list[0];
}

// مرادفات إضافية للمحافظات لتسهيل الكشف التلقائي من النصوص الحرة القديمة
const GOV_ALIASES: { needle: string; governorate: string }[] = [
  { needle: "القاهره", governorate: "القاهرة" },
  { needle: "قاهره", governorate: "القاهرة" },
  { needle: "الجيزه", governorate: "الجيزة" },
  { needle: "جيزه", governorate: "الجيزة" },
  { needle: "الاسكندريه", governorate: "الاسكندرية -داخلي" },
  { needle: "اسكندريه", governorate: "الاسكندرية -داخلي" },
  { needle: "القليوبيه", governorate: "القليوبية" },
  { needle: "قليوبيه", governorate: "القليوبية" },
  { needle: "المنوفيه", governorate: "المنوفية" },
  { needle: "منوفيه", governorate: "المنوفية" },
  { needle: "الغربيه", governorate: "الغربية" },
  { needle: "غربيه", governorate: "الغربية" },
  { needle: "الدقهليه", governorate: "الدقهلية" },
  { needle: "دقهليه", governorate: "الدقهلية" },
  { needle: "كفر الشيخ", governorate: "كفر الشيخ" },
  { needle: "كفرالشيخ", governorate: "كفر الشيخ" },
  { needle: "دمياط", governorate: "دمياط" },
  { needle: "بورسعيد", governorate: "بورسعيد" },
  { needle: "بور سعيد", governorate: "بورسعيد" },
  { needle: "الاسماعيليه", governorate: "الاسماعيلية" },
  { needle: "اسماعيليه", governorate: "الاسماعيلية" },
  { needle: "السويس", governorate: "السويس" },
  { needle: "شرم الشيخ", governorate: "شرم الشيخ" },
  { needle: "الشرقيه", governorate: "الشرقية" },
  { needle: "شرقيه", governorate: "الشرقية" },
  { needle: "البحيره", governorate: "البحيرة" },
  { needle: "بحيره", governorate: "البحيرة" },
  { needle: "مرسي مطروح", governorate: "مرسي مطروح" },
  { needle: "مطروح", governorate: "مرسي مطروح" },
  { needle: "الفيوم", governorate: "الفيوم" },
  { needle: "فيوم", governorate: "الفيوم" },
  { needle: "بني سويف", governorate: "بني سويف" },
  { needle: "المنيا", governorate: "المنيا" },
  { needle: "منيا", governorate: "المنيا" },
  { needle: "اسيوط", governorate: "اسيوط" },
  { needle: "سوهاج", governorate: "سوهاج" },
  { needle: "قنا", governorate: "قنا" },
  { needle: "الاقصر", governorate: "الاقصر" },
  { needle: "اقصر", governorate: "الاقصر" },
  { needle: "اسوان", governorate: "اسوان" },
  { needle: "الوادي الجديد", governorate: "الوادي الجديد" },
  { needle: "الغردقه", governorate: "الغردقة" },
  { needle: "غردقه", governorate: "الغردقة" },
  { needle: "العين السخنه", governorate: "العين السخنة" },
  { needle: "جنوب سيناء", governorate: "جنوب سيناء" },
  { needle: "جنوب سينا", governorate: "جنوب سيناء" },
  { needle: "البحر الاحمر", governorate: "البحر الاحمر" },
  { needle: "شمال سيناء", governorate: "شمال سيناء" },
  { needle: "شمال سينا", governorate: "شمال سيناء" },
].sort((a, b) => b.needle.length - a.needle.length);

const SKIP_AUTO_AREAS = new Set(["غير موضح", "المكتب", "الشرق", "العرب", "جنوب"]);

const ALL_AREA_ENTRIES = SHIPPING_ZONES.flatMap((z) =>
  z.areas
    .filter((a) => !SKIP_AUTO_AREAS.has(a))
    .map((area) => ({ governorate: z.governorate, area, norm: normalizeArabicZone(area) }))
).sort((a, b) => b.norm.length - a.norm.length);

function containsPhrase(haystackNorm: string, needleNorm: string): boolean {
  if (!haystackNorm || !needleNorm) return false;
  return ` ${haystackNorm} `.includes(` ${needleNorm} `);
}

/** التعرّف الذكي على المحافظة والمنطقة من نص العنوان الحر (للأوردرات القديمة أو التحرير) */
export function detectGovernorateAndArea(address: string): { governorate: string; area: string } {
  const norm = normalizeArabicZone(address);
  if (!norm) return { governorate: "", area: "" };

  // 1. البحث عن المحافظة أولاً
  let matchedGov = "";
  for (const z of SHIPPING_ZONES) {
    if (containsPhrase(norm, normalizeArabicZone(z.governorate))) {
      matchedGov = z.governorate;
      break;
    }
  }
  if (!matchedGov) {
    for (const alias of GOV_ALIASES) {
      if (containsPhrase(norm, alias.needle)) {
        matchedGov = alias.governorate;
        break;
      }
    }
  }

  if (matchedGov) {
    const govAreas = [...(ZONE_MAP.get(matchedGov) ?? [])]
      .filter((a) => a !== "غير موضح" && a !== "المكتب")
      .sort((a, b) => normalizeArabicZone(b).length - normalizeArabicZone(a).length);
    const govNorm = normalizeArabicZone(matchedGov);
    for (const a of govAreas) {
      const aNorm = normalizeArabicZone(a);
      if (aNorm !== govNorm && containsPhrase(norm, aNorm)) {
        return { governorate: matchedGov, area: a };
      }
    }
    return { governorate: matchedGov, area: defaultAreaForGovernorate(matchedGov) };
  }

  // 2. لم تُذكر المحافظة صراحةً: نبحث في أسماء المناطق
  for (const entry of ALL_AREA_ENTRIES) {
    if (containsPhrase(norm, entry.norm)) {
      return { governorate: entry.governorate, area: entry.area };
    }
  }

  return { governorate: "", area: "" };
}

/** دمج المحافظة واسم المنطقة وتفاصيل العنوان في نص موحّد بلا تكرار */
export function composeFullAddress(governorate: string, area: string, details: string): string {
  const gov = governorate.trim();
  const ar = area.trim();
  const det = details.trim();
  const detNorm = normalizeArabicZone(det);
  const govNorm = normalizeArabicZone(gov);
  const arNorm = normalizeArabicZone(ar);

  const parts: string[] = [];
  if (gov && !containsPhrase(detNorm, govNorm)) {
    parts.push(gov);
  }
  if (ar && arNorm !== govNorm && !containsPhrase(detNorm, arNorm)) {
    parts.push(ar);
  }
  if (det) {
    parts.push(det);
  }
  return parts.join(" - ");
}

/** إزالة بادئة المحافظة والمنطقة عند تحميل أوردر للتعديل حتى لا تتكرر في حقل التفاصيل */
export function stripAddressPrefix(fullAddress: string, governorate: string, area: string): string {
  const clean = fullAddress.trim();
  if (!clean) return "";
  const segments = clean.split(/\s*-\s*/).map((s) => s.trim()).filter(Boolean);
  const govNorm = normalizeArabicZone(governorate);
  const arNorm = normalizeArabicZone(area);
  let idx = 0;
  if (idx < segments.length && govNorm && normalizeArabicZone(segments[idx]) === govNorm) idx++;
  if (idx < segments.length && arNorm && normalizeArabicZone(segments[idx]) === arNorm) idx++;
  return segments.slice(idx).join(" - ");
}
