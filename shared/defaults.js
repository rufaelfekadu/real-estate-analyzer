/** Shared seed data for client and API (single source of truth). */
export const defaultProperties = [
  {
    id: 1,
    title: "Bole apartment",
    subcity: "Bole",
    area_m2: 120,
    bedrooms: 3,
    bathrooms: 2,
    price_etb: 18500000,
    price_per_m2: 154167,
    distance_to_main_road_min: 4,
    school_access_10: 8,
    hospital_access_10: 9,
    safety_10: 8,
    infrastructure_10: 8,
    rental_demand_10: 9,
    appreciation_potential_10: 8,
    legal_clarity_10: 7,
    build_quality_10: 8,
    notes: "Good rental demand, near key roads.",
    user_target_score: 86,
    media: [],
  },
  {
    id: 2,
    title: "CMC villa",
    subcity: "Yeka / CMC",
    area_m2: 240,
    bedrooms: 4,
    bathrooms: 3,
    price_etb: 26500000,
    price_per_m2: 110417,
    distance_to_main_road_min: 8,
    school_access_10: 7,
    hospital_access_10: 7,
    safety_10: 8,
    infrastructure_10: 7,
    rental_demand_10: 6,
    appreciation_potential_10: 8,
    legal_clarity_10: 8,
    build_quality_10: 8,
    notes: "Larger property, lower yield potential but strong family appeal.",
    user_target_score: 78,
    media: [],
  },
  {
    id: 3,
    title: "Ayat condo",
    subcity: "Ayat",
    area_m2: 95,
    bedrooms: 2,
    bathrooms: 2,
    price_etb: 9700000,
    price_per_m2: 102105,
    distance_to_main_road_min: 6,
    school_access_10: 7,
    hospital_access_10: 6,
    safety_10: 7,
    infrastructure_10: 6,
    rental_demand_10: 7,
    appreciation_potential_10: 7,
    legal_clarity_10: 8,
    build_quality_10: 6,
    notes: "More affordable entry point.",
    user_target_score: 73,
    media: [],
  },
];

/** Default shape for new listings (matches app form; used by API + bot). */
export const emptyPropertyTemplate = {
  title: "",
  subcity: "",
  area_m2: 100,
  bedrooms: 2,
  bathrooms: 2,
  price_etb: 10000000,
  price_per_m2: 100000,
  distance_to_main_road_min: 5,
  school_access_10: 5,
  hospital_access_10: 5,
  safety_10: 5,
  infrastructure_10: 5,
  rental_demand_10: 5,
  appreciation_potential_10: 5,
  legal_clarity_10: 5,
  build_quality_10: 5,
  notes: "",
  user_target_score: 75,
  media: [],
};

/**
 * Merge partial intake fields into a full property row for Telegram (or similar) submissions.
 */
export function buildListingFromPartial(partial, id) {
  const base = { ...emptyPropertyTemplate };
  for (const key of Object.keys(emptyPropertyTemplate)) {
    if (partial[key] === undefined || partial[key] === null) continue;
    const templateVal = emptyPropertyTemplate[key];
    if (typeof templateVal === "number") {
      const n = Number(partial[key]);
      base[key] = Number.isFinite(n) ? n : templateVal;
    } else if (key === "media" && Array.isArray(partial.media)) {
      base.media = partial.media;
    } else {
      base[key] = partial[key];
    }
  }
  base.id = id;
  const area = Number(base.area_m2);
  const price = Number(base.price_etb);
  if (area > 0 && Number.isFinite(price)) {
    base.price_per_m2 = Math.round(price / area);
  }
  if (!base.title || String(base.title).trim() === "") {
    base.title = `Listing ${id}`;
  }
  base.source = "telegram";
  base.pending_review = true;
  return base;
}

export const starterWeights = {
  price_per_m2: 20,
  rental_demand_10: 16,
  appreciation_potential_10: 16,
  legal_clarity_10: 14,
  build_quality_10: 10,
  safety_10: 8,
  infrastructure_10: 6,
  school_access_10: 4,
  hospital_access_10: 3,
  distance_to_main_road_min: 3,
};
