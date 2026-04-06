// @ts-nocheck
import { useEffect, useMemo, useRef, useState } from "react";

export type RealEstateAnalyzerProps = {
  onLogout?: () => void;
  onUnauthorized?: () => void;
};
import { defaultProperties, emptyPropertyTemplate, starterWeights } from "../../shared/defaults.js";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Slider } from "@/components/ui/slider";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { BarChart3, Brain, Download, Home, ImagePlus, LogOut, Plus, Trash2, Upload, MapPin, Calculator, Star, X } from "lucide-react";
import { ResponsiveContainer, ScatterChart, Scatter, XAxis, YAxis, CartesianGrid, Tooltip, BarChart, Bar, RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis, Radar } from "recharts";

const metricConfig = [
  { key: "price_per_m2", label: "Price / m2", better: "lower", group: "financial" },
  { key: "rental_demand_10", label: "Rental demand", better: "higher", group: "financial" },
  { key: "appreciation_potential_10", label: "Appreciation potential", better: "higher", group: "financial" },
  { key: "legal_clarity_10", label: "Legal clarity", better: "higher", group: "risk" },
  { key: "build_quality_10", label: "Build quality", better: "higher", group: "quality" },
  { key: "safety_10", label: "Safety", better: "higher", group: "location" },
  { key: "infrastructure_10", label: "Infrastructure", better: "higher", group: "location" },
  { key: "school_access_10", label: "School access", better: "higher", group: "location" },
  { key: "hospital_access_10", label: "Hospital access", better: "higher", group: "location" },
  { key: "distance_to_main_road_min", label: "Minutes to main road", better: "lower", group: "location" },
];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function formatCurrency(value) {
  if (!Number.isFinite(value)) return "-";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "ETB",
    maximumFractionDigits: 0,
  }).format(value);
}

function formatNumber(value) {
  if (!Number.isFinite(value)) return "-";
  return new Intl.NumberFormat("en-US").format(value);
}

function downloadText(filename, text) {
  const blob = new Blob([text], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function normalizeSeries(values, better = "higher") {
  const valid = values.filter((v) => Number.isFinite(v));
  const min = Math.min(...valid);
  const max = Math.max(...valid);

  return values.map((value) => {
    if (!Number.isFinite(value)) return 0;
    if (max === min) return 100;
    const raw = ((value - min) / (max - min)) * 100;
    return better === "higher" ? raw : 100 - raw;
  });
}

function scoreProperties(properties, weights) {
  const normalized = {};
  metricConfig.forEach((metric) => {
    normalized[metric.key] = normalizeSeries(
      properties.map((p) => Number(p[metric.key])),
      metric.better
    );
  });

  const totalWeight = Object.values(weights).reduce((a, b) => a + b, 0) || 1;

  return properties.map((property, index) => {
    let weighted = 0;
    metricConfig.forEach((metric) => {
      weighted += (normalized[metric.key][index] || 0) * (weights[metric.key] || 0);
    });

    const weightedScore = weighted / totalWeight;
    return {
      ...property,
      weightedScore: Number(weightedScore.toFixed(1)),
      normalizedMetrics: metricConfig.reduce((acc, metric) => {
        acc[metric.key] = Number((normalized[metric.key][index] || 0).toFixed(1));
        return acc;
      }, {}),
    };
  }).sort((a, b) => b.weightedScore - a.weightedScore);
}

function computeFeatureVector(p) {
  return [
    Number(p.price_per_m2) || 0,
    Number(p.rental_demand_10) || 0,
    Number(p.appreciation_potential_10) || 0,
    Number(p.legal_clarity_10) || 0,
    Number(p.build_quality_10) || 0,
    Number(p.safety_10) || 0,
    Number(p.infrastructure_10) || 0,
    Number(p.school_access_10) || 0,
    Number(p.hospital_access_10) || 0,
    Number(p.distance_to_main_road_min) || 0,
    Number(p.area_m2) || 0,
    Number(p.bedrooms) || 0,
    Number(p.bathrooms) || 0,
  ];
}

function columnMeans(matrix) {
  if (matrix.length === 0) return [];
  const cols = matrix[0].length;
  const means = Array(cols).fill(0);
  matrix.forEach((row) => {
    row.forEach((value, i) => {
      means[i] += value;
    });
  });
  return means.map((sum) => sum / matrix.length);
}

function columnStd(matrix, means) {
  if (matrix.length === 0) return [];
  const cols = matrix[0].length;
  const vars = Array(cols).fill(0);
  matrix.forEach((row) => {
    row.forEach((value, i) => {
      vars[i] += (value - means[i]) ** 2;
    });
  });
  return vars.map((sum) => Math.sqrt(sum / matrix.length) || 1);
}

function standardizeRow(row, means, stds) {
  return row.map((v, i) => (v - means[i]) / (stds[i] || 1));
}

function dot(a, b) {
  return a.reduce((sum, v, i) => sum + v * b[i], 0);
}

function trainSimpleLinearRegression(properties) {
  const training = properties.filter((p) => Number.isFinite(Number(p.user_target_score)));
  if (training.length < 3) {
    return { ok: false, reason: "Add at least 3 properties with your own target score to train the model." };
  }

  const Xraw = training.map(computeFeatureVector);
  const y = training.map((p) => Number(p.user_target_score));
  const means = columnMeans(Xraw);
  const stds = columnStd(Xraw, means);
  const X = Xraw.map((row) => [1, ...standardizeRow(row, means, stds)]);
  let weights = Array(X[0].length).fill(0);
  const learningRate = 0.03;
  const iterations = 800;
  const n = X.length;

  for (let iter = 0; iter < iterations; iter++) {
    const gradients = Array(weights.length).fill(0);

    for (let i = 0; i < n; i++) {
      const prediction = dot(X[i], weights);
      const error = prediction - y[i];
      for (let j = 0; j < weights.length; j++) {
        gradients[j] += (2 / n) * error * X[i][j];
      }
    }

    for (let j = 0; j < weights.length; j++) {
      weights[j] -= learningRate * gradients[j];
    }
  }

  const preds = X.map((row) => dot(row, weights));
  const meanY = y.reduce((a, b) => a + b, 0) / y.length;
  const ssRes = y.reduce((sum, actual, i) => sum + (actual - preds[i]) ** 2, 0);
  const ssTot = y.reduce((sum, actual) => sum + (actual - meanY) ** 2, 0) || 1;
  const r2 = 1 - ssRes / ssTot;

  return {
    ok: true,
    weights,
    means,
    stds,
    r2: Number(r2.toFixed(3)),
    predict: (property) => {
      const row = [1, ...standardizeRow(computeFeatureVector(property), means, stds)];
      return clamp(dot(row, weights), 0, 100);
    },
  };
}

function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const headers = lines[0].split(",").map((h) => h.trim());
  return lines.slice(1).map((line, index) => {
    const cols = line.split(",");
    const obj = { id: Date.now() + index };
    headers.forEach((header, i) => {
      const raw = (cols[i] || "").trim();
      const numeric = Number(raw);
      obj[header] = raw === "" ? "" : Number.isNaN(numeric) ? raw : numeric;
    });
    return obj;
  });
}

const emptyForm = { ...emptyPropertyTemplate };

export default function RealEstateAnalyzer({ onLogout, onUnauthorized }: RealEstateAnalyzerProps = {}) {
  const [properties, setProperties] = useState(null);
  const [weights, setWeights] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [selectedId, setSelectedId] = useState("");
  const [loadError, setLoadError] = useState(null);
  const [saveError, setSaveError] = useState(null);
  const [mediaUploadError, setMediaUploadError] = useState(null);
  const [mediaUploading, setMediaUploading] = useState(false);
  const mediaFileInputRef = useRef(null);

  useEffect(() => {
    fetch("/api/state", { credentials: "include" })
      .then((r) => {
        if (r.status === 401) {
          onUnauthorized?.();
          throw new Error("unauthorized");
        }
        if (!r.ok) throw new Error("bad response");
        return r.json();
      })
      .then((data) => {
        const nextProps = Array.isArray(data.properties) ? data.properties : defaultProperties;
        const nextWeights = data.weights && typeof data.weights === "object" ? data.weights : starterWeights;
        setProperties(nextProps);
        setWeights(nextWeights);
        if (nextProps[0]) setSelectedId(String(nextProps[0].id));
        setLoadError(null);
      })
      .catch((err) => {
        if (err && err.message === "unauthorized") return;
        setLoadError("Could not load data from the server. Using local defaults — start the API with npm run dev.");
        setProperties(defaultProperties);
        setWeights(starterWeights);
        setSelectedId(String(defaultProperties[0].id));
      });
  }, [onUnauthorized]);

  useEffect(() => {
    if (!properties || !weights) return;
    const handle = setTimeout(() => {
      fetch("/api/state", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ properties, weights }),
      })
        .then((r) => {
          if (r.status === 401) {
            onUnauthorized?.();
            throw new Error("unauthorized");
          }
          if (!r.ok) throw new Error("save failed");
          setSaveError(null);
        })
        .catch((err) => {
          if (err && err.message === "unauthorized") return;
          setSaveError("Could not save to the database. Is the API running?");
        });
    }, 400);
    return () => clearTimeout(handle);
  }, [properties, weights, onUnauthorized]);

  const ranked = useMemo(() => {
    if (!properties || !weights) return [];
    return scoreProperties(properties, weights);
  }, [properties, weights]);
  const mlModel = useMemo(() => trainSimpleLinearRegression(properties || []), [properties]);

  const enriched = useMemo(() => {
    return ranked.map((p) => ({
      ...p,
      mlScore: mlModel.ok ? Number(mlModel.predict(p).toFixed(1)) : null,
    }));
  }, [ranked, mlModel]);

  const selected = enriched.find((p) => p.id.toString() === selectedId) || enriched[0];

  async function uploadMediaFiles(fileList) {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setMediaUploadError(null);
    setMediaUploading(true);
    const newItems = [];
    try {
      for (const file of files) {
        const fd = new FormData();
        fd.append("file", file);
        const r = await fetch("/api/upload", { method: "POST", credentials: "include", body: fd });
        if (r.status === 401) {
          onUnauthorized?.();
          setMediaUploadError("Session expired. Please sign in again.");
          return;
        }
        let data = {};
        try {
          data = await r.json();
        } catch {
          data = {};
        }
        if (!r.ok) {
          setMediaUploadError(data.error || "Upload failed");
          continue;
        }
        newItems.push({
          url: data.url,
          name: data.originalName || file.name,
          kind: data.kind === "video" ? "video" : "image",
        });
      }
      if (newItems.length > 0) {
        setForm((prev) => ({ ...prev, media: [...(prev.media || []), ...newItems] }));
      }
    } finally {
      setMediaUploading(false);
    }
  }

  function removeMediaItem(index) {
    setForm((prev) => ({
      ...prev,
      media: (prev.media || []).filter((_, i) => i !== index),
    }));
  }

  const groupRadarData = selected
    ? [
        {
          dimension: "Financial",
          value: Math.round((selected.normalizedMetrics.price_per_m2 + selected.normalizedMetrics.rental_demand_10 + selected.normalizedMetrics.appreciation_potential_10) / 3),
        },
        {
          dimension: "Location",
          value: Math.round((selected.normalizedMetrics.safety_10 + selected.normalizedMetrics.infrastructure_10 + selected.normalizedMetrics.school_access_10 + selected.normalizedMetrics.hospital_access_10 + selected.normalizedMetrics.distance_to_main_road_min) / 5),
        },
        {
          dimension: "Risk",
          value: Math.round(selected.normalizedMetrics.legal_clarity_10),
        },
        {
          dimension: "Quality",
          value: Math.round(selected.normalizedMetrics.build_quality_10),
        },
      ]
    : [];

  function addProperty() {
    const newProp = {
      ...form,
      id: Date.now(),
      title: form.title || `Property ${properties.length + 1}`,
      price_per_m2: form.area_m2 ? Math.round(Number(form.price_etb) / Number(form.area_m2)) : Number(form.price_per_m2),
    };
    setProperties((prev) => [newProp, ...prev]);
    setSelectedId(String(newProp.id));
    setForm(emptyForm);
  }

  function removeProperty(id) {
    const next = properties.filter((p) => p.id !== id);
    setProperties(next);
    if (selectedId === String(id) && next[0]) setSelectedId(String(next[0].id));
  }

  function markReviewed() {
    setProperties((prev) =>
      prev.map((p) => (p.id.toString() === selectedId ? { ...p, pending_review: false } : p))
    );
  }

  function exportJson() {
    downloadText("addis-real-estate-data.json", JSON.stringify(properties, null, 2));
  }

  function exportCsvTemplate() {
    const headers = Object.keys(emptyForm).filter((k) => k !== "media");
    const csv = `${headers.join(",")}\n${headers.map((h) => emptyForm[h]).join(",")}`;
    downloadText("real-estate-template.csv", csv);
  }

  function importCsv(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      const imported = parseCsv(String(e.target?.result || ""));
      if (imported.length > 0) {
        const normalized = imported.map((item, idx) => ({
          ...emptyForm,
          ...item,
          id: Date.now() + idx,
          price_per_m2: item.area_m2 ? Math.round(Number(item.price_etb) / Number(item.area_m2)) : Number(item.price_per_m2 || 0),
          media: Array.isArray(item.media) ? item.media : [],
        }));
        setProperties(normalized);
        setSelectedId(String(normalized[0].id));
      }
    };
    reader.readAsText(file);
  }

  const chartData = enriched.map((p) => ({
    name: p.title,
    weightedScore: p.weightedScore,
    mlScore: p.mlScore ?? 0,
    price_per_m2: p.price_per_m2,
  }));

  if (!properties || !weights) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-8">
        <div className="text-center space-y-2 max-w-md">
          <p className="text-lg font-medium text-slate-800">Loading…</p>
          <p className="text-sm text-slate-500">Connecting to local database</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-8">
      <div className="mx-auto max-w-7xl space-y-6">
        {loadError ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">{loadError}</div>
        ) : null}
        {saveError ? (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-950">{saveError}</div>
        ) : null}
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">Real Estate Analyzer</h1>
            <p className="text-slate-600 mt-1 max-w-3xl">
              Organize listings, compare properties across multiple dimensions, and train a small in-browser model from your own preferences.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {typeof onLogout === "function" ? (
              <Button variant="outline" onClick={() => onLogout()}>
                <LogOut className="mr-2 h-4 w-4" /> Log out
              </Button>
            ) : null}
            <Button variant="outline" onClick={exportCsvTemplate}><Download className="mr-2 h-4 w-4" /> CSV template</Button>
            <Button variant="outline" onClick={exportJson}><Download className="mr-2 h-4 w-4" /> Export JSON</Button>
            <label className="inline-flex cursor-pointer items-center">
              <input type="file" accept=".csv" className="hidden" onChange={(e) => e.target.files?.[0] && importCsv(e.target.files[0])} />
              <span className="inline-flex h-10 items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium shadow-sm">
                <Upload className="mr-2 h-4 w-4" /> Import CSV
              </span>
            </label>
          </div>
        </div>

        <div className="grid gap-6 lg:grid-cols-3">
          <Card className="rounded-2xl shadow-sm lg:col-span-2">
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><BarChart3 className="h-5 w-5" /> Ranked properties</CardTitle>
              <CardDescription>Weighted score is rule-based. ML score is learned from your own target scores.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 md:grid-cols-3">
                <div className="rounded-2xl bg-white p-4 border">
                  <div className="text-sm text-slate-500">Tracked properties</div>
                  <div className="text-2xl font-bold mt-1">{properties.length}</div>
                </div>
                <div className="rounded-2xl bg-white p-4 border">
                  <div className="text-sm text-slate-500">Best weighted score</div>
                  <div className="text-2xl font-bold mt-1">{enriched[0]?.weightedScore ?? "-"}</div>
                </div>
                <div className="rounded-2xl bg-white p-4 border">
                  <div className="text-sm text-slate-500">ML model fit (R²)</div>
                  <div className="text-2xl font-bold mt-1">{mlModel.ok ? mlModel.r2 : "Not ready"}</div>
                </div>
              </div>

              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="name" hide />
                    <YAxis domain={[0, 100]} />
                    <Tooltip />
                    <Bar dataKey="weightedScore" name="Weighted score" radius={[8, 8, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <div className="rounded-2xl border overflow-hidden bg-white">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Property</TableHead>
                      <TableHead>Location</TableHead>
                      <TableHead>Price</TableHead>
                      <TableHead>Price / m2</TableHead>
                      <TableHead>Weighted</TableHead>
                      <TableHead>ML</TableHead>
                      <TableHead></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {enriched.map((property) => (
                      <TableRow key={property.id} className={selectedId === String(property.id) ? "bg-slate-50" : ""}>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium">{property.title}</span>
                            {property.pending_review ? (
                              <Badge variant="outline" className="text-amber-800 border-amber-300 bg-amber-50">
                                Pending review
                              </Badge>
                            ) : null}
                          </div>
                          <div className="text-xs text-slate-500">{property.bedrooms} bed • {property.bathrooms} bath • {property.area_m2} m2</div>
                        </TableCell>
                        <TableCell>{property.subcity}</TableCell>
                        <TableCell>{formatCurrency(property.price_etb)}</TableCell>
                        <TableCell>{formatCurrency(property.price_per_m2)}</TableCell>
                        <TableCell><Badge variant="secondary">{property.weightedScore}</Badge></TableCell>
                        <TableCell><Badge>{property.mlScore ?? "-"}</Badge></TableCell>
                        <TableCell>
                          <div className="flex justify-end gap-2">
                            <Button variant="outline" size="sm" onClick={() => setSelectedId(String(property.id))}>View</Button>
                            <Button variant="ghost" size="icon" onClick={() => removeProperty(property.id)}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          <Card className="rounded-2xl shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Plus className="h-5 w-5" /> Add property</CardTitle>
              <CardDescription>Use your own manual research data from listings and site visits.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <Label>Title</Label>
                  <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Bole apartment" />
                </div>
                <div className="col-span-2">
                  <Label>Subcity / area</Label>
                  <Input value={form.subcity} onChange={(e) => setForm({ ...form, subcity: e.target.value })} placeholder="Bole, Kazanchis, Ayat..." />
                </div>
                <div>
                  <Label>Area (m2)</Label>
                  <Input type="number" value={form.area_m2} onChange={(e) => setForm({ ...form, area_m2: Number(e.target.value) })} />
                </div>
                <div>
                  <Label>Price (ETB)</Label>
                  <Input type="number" value={form.price_etb} onChange={(e) => setForm({ ...form, price_etb: Number(e.target.value) })} />
                </div>
                <div>
                  <Label>Bedrooms</Label>
                  <Input type="number" value={form.bedrooms} onChange={(e) => setForm({ ...form, bedrooms: Number(e.target.value) })} />
                </div>
                <div>
                  <Label>Bathrooms</Label>
                  <Input type="number" value={form.bathrooms} onChange={(e) => setForm({ ...form, bathrooms: Number(e.target.value) })} />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {[
                  ["rental_demand_10", "Rental demand"],
                  ["appreciation_potential_10", "Appreciation potential"],
                  ["legal_clarity_10", "Legal clarity"],
                  ["build_quality_10", "Build quality"],
                  ["safety_10", "Safety"],
                  ["infrastructure_10", "Infrastructure"],
                  ["school_access_10", "School access"],
                  ["hospital_access_10", "Hospital access"],
                ].map(([key, label]) => (
                  <div key={key}>
                    <Label>{label} (1-10)</Label>
                    <Input
                      type="number"
                      min="1"
                      max="10"
                      value={form[key]}
                      onChange={(e) => setForm({ ...form, [key]: Number(e.target.value) })}
                    />
                  </div>
                ))}
                <div>
                  <Label>Minutes to main road</Label>
                  <Input type="number" value={form.distance_to_main_road_min} onChange={(e) => setForm({ ...form, distance_to_main_road_min: Number(e.target.value) })} />
                </div>
                <div>
                  <Label>Your target score (0-100)</Label>
                  <Input type="number" value={form.user_target_score} onChange={(e) => setForm({ ...form, user_target_score: Number(e.target.value) })} />
                </div>
                <div className="col-span-2">
                  <Label>Notes</Label>
                  <Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Broker name, legal notes, visit summary, renovation need..." />
                </div>
                <div className="col-span-2 space-y-2">
                  <Label>Media (optional)</Label>
                  <p className="text-xs text-slate-500">Photos or short clips from viewings.</p>
                  {mediaUploadError ? <div className="text-xs text-red-600">{mediaUploadError}</div> : null}
                  <div className="flex flex-wrap gap-2">
                    {(form.media || []).map((m, i) => (
                      <div
                        key={`${m.url}-${i}`}
                        className="relative flex max-w-full items-center gap-2 rounded-lg border bg-white px-2 py-1.5 pr-8 text-sm text-slate-700"
                      >
                        <span className="truncate">{m.name || m.url}</span>
                        <button
                          type="button"
                          className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                          onClick={() => removeMediaItem(i)}
                          aria-label="Remove"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                  <input
                    ref={mediaFileInputRef}
                    type="file"
                    multiple
                    accept="image/*,video/*"
                    className="hidden"
                    disabled={mediaUploading}
                    onChange={(e) => {
                      const files = e.target.files;
                      if (files?.length) uploadMediaFiles(files);
                      e.target.value = "";
                    }}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    disabled={mediaUploading}
                    onClick={() => mediaFileInputRef.current?.click()}
                  >
                    <ImagePlus className="mr-2 h-4 w-4" />
                    {mediaUploading ? "Uploading…" : "Add files"}
                  </Button>
                </div>
              </div>

              <Button className="w-full" onClick={addProperty}><Plus className="mr-2 h-4 w-4" /> Save property</Button>
            </CardContent>
          </Card>
        </div>

        <Tabs defaultValue="weights" className="space-y-6">
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="weights">Weights</TabsTrigger>
            <TabsTrigger value="analysis">Analysis</TabsTrigger>
            <TabsTrigger value="selected">Selected property</TabsTrigger>
          </TabsList>

          <TabsContent value="weights">
            <Card className="rounded-2xl shadow-sm">
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Calculator className="h-5 w-5" /> Adjust importance</CardTitle>
                <CardDescription>Use sliders to reflect your own investment strategy.</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="grid gap-6 md:grid-cols-2">
                  {metricConfig.map((metric) => (
                    <div key={metric.key} className="rounded-2xl border p-4 bg-white">
                      <div className="mb-3 flex items-center justify-between gap-4">
                        <div>
                          <div className="font-medium">{metric.label}</div>
                          <div className="text-xs text-slate-500 capitalize">{metric.group} • better when {metric.better}</div>
                        </div>
                        <Badge variant="secondary">{weights[metric.key]}</Badge>
                      </div>
                      <Slider
                        value={[weights[metric.key]]}
                        min={0}
                        max={30}
                        step={1}
                        onValueChange={(value) => setWeights((prev) => ({ ...prev, [metric.key]: value[0] }))}
                      />
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="analysis">
            <div className="grid gap-6 lg:grid-cols-2">
              <Card className="rounded-2xl shadow-sm">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2"><Brain className="h-5 w-5" /> ML comparison</CardTitle>
                  <CardDescription>
                    {mlModel.ok
                      ? "This model learns from your target scores to approximate your preferences."
                      : mlModel.reason}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="h-80 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <ScatterChart>
                        <CartesianGrid />
                        <XAxis type="number" dataKey="weightedScore" name="Weighted" domain={[0, 100]} />
                        <YAxis type="number" dataKey="mlScore" name="ML" domain={[0, 100]} />
                        <Tooltip cursor={{ strokeDasharray: "3 3" }} />
                        <Scatter data={chartData} />
                      </ScatterChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="rounded-2xl border p-4 bg-white text-sm text-slate-600">
                    Use the gap between weighted score and ML score to spot mismatches. If a property scores high in your manual rules but low in ML, your past ratings suggest hidden issues. The opposite may reveal undervalued opportunities.
                  </div>
                </CardContent>
              </Card>

              <Card className="rounded-2xl shadow-sm">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2"><Star className="h-5 w-5" /> Strategy notes</CardTitle>
                  <CardDescription>Suggested workflow for your research process.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4 text-sm text-slate-700">
                  <div className="rounded-2xl border p-4 bg-white">
                    <div className="font-medium mb-1">1. Start with comparable metrics</div>
                    Track price per m2, legal clarity, access, and rental demand for every property.
                  </div>
                  <div className="rounded-2xl border p-4 bg-white">
                    <div className="font-medium mb-1">2. Add your judgment</div>
                    After each viewing, give the property a target score from 0 to 100. The model will begin learning your taste.
                  </div>
                  <div className="rounded-2xl border p-4 bg-white">
                    <div className="font-medium mb-1">3. Re-check outliers</div>
                    Focus on listings where ML and weighted rankings disagree most.
                  </div>
                  <div className="rounded-2xl border p-4 bg-white">
                    <div className="font-medium mb-1">4. Keep legal and infrastructure notes detailed</div>
                    These often matter more than surface-level price differences.
                  </div>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          <TabsContent value="selected">
            {selected && (
              <div className="grid gap-6 lg:grid-cols-3">
                <Card className="rounded-2xl shadow-sm lg:col-span-2">
                  <CardHeader>
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div>
                        <CardTitle className="flex flex-wrap items-center gap-2">
                          <Home className="h-5 w-5 shrink-0" /> {selected.title}
                          {selected.pending_review ? (
                            <Badge variant="outline" className="text-amber-800 border-amber-300 bg-amber-50">
                              Pending review
                            </Badge>
                          ) : null}
                        </CardTitle>
                        <CardDescription className="flex items-center gap-2 mt-1">
                          <MapPin className="h-4 w-4 shrink-0" /> {selected.subcity}
                        </CardDescription>
                      </div>
                      {selected.pending_review ? (
                        <Button type="button" variant="secondary" onClick={markReviewed} className="shrink-0">
                          Mark reviewed
                        </Button>
                      ) : null}
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-6">
                    <div className="grid gap-4 md:grid-cols-4">
                      <div className="rounded-2xl border p-4 bg-white"><div className="text-sm text-slate-500">Price</div><div className="text-lg font-semibold">{formatCurrency(selected.price_etb)}</div></div>
                      <div className="rounded-2xl border p-4 bg-white"><div className="text-sm text-slate-500">Price / m2</div><div className="text-lg font-semibold">{formatCurrency(selected.price_per_m2)}</div></div>
                      <div className="rounded-2xl border p-4 bg-white"><div className="text-sm text-slate-500">Weighted</div><div className="text-lg font-semibold">{selected.weightedScore}</div></div>
                      <div className="rounded-2xl border p-4 bg-white"><div className="text-sm text-slate-500">ML</div><div className="text-lg font-semibold">{selected.mlScore ?? "-"}</div></div>
                    </div>

                    <div className="grid gap-4 md:grid-cols-2">
                      <div className="rounded-2xl border p-4 bg-white">
                        <div className="font-medium mb-3">Raw metrics</div>
                        <div className="space-y-2 text-sm">
                          <div className="flex justify-between"><span>Area</span><span>{formatNumber(selected.area_m2)} m2</span></div>
                          <div className="flex justify-between"><span>Bedrooms</span><span>{selected.bedrooms}</span></div>
                          <div className="flex justify-between"><span>Bathrooms</span><span>{selected.bathrooms}</span></div>
                          <div className="flex justify-between"><span>Rental demand</span><span>{selected.rental_demand_10}/10</span></div>
                          <div className="flex justify-between"><span>Appreciation</span><span>{selected.appreciation_potential_10}/10</span></div>
                          <div className="flex justify-between"><span>Legal clarity</span><span>{selected.legal_clarity_10}/10</span></div>
                          <div className="flex justify-between"><span>Build quality</span><span>{selected.build_quality_10}/10</span></div>
                          <div className="flex justify-between"><span>Safety</span><span>{selected.safety_10}/10</span></div>
                          <div className="flex justify-between"><span>Infrastructure</span><span>{selected.infrastructure_10}/10</span></div>
                        </div>
                      </div>

                      <div className="rounded-2xl border p-4 bg-white">
                        <div className="font-medium mb-3">Normalized profile</div>
                        <div className="h-72 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <RadarChart data={groupRadarData}>
                              <PolarGrid />
                              <PolarAngleAxis dataKey="dimension" />
                              <PolarRadiusAxis domain={[0, 100]} />
                              <Radar dataKey="value" fillOpacity={0.5} />
                            </RadarChart>
                          </ResponsiveContainer>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-2xl border p-4 bg-white">
                      <div className="font-medium mb-2">Notes</div>
                      <div className="text-sm text-slate-700 whitespace-pre-wrap">{selected.notes || "No notes yet."}</div>
                    </div>

                    {selected.media && selected.media.length > 0 ? (
                      <div className="rounded-2xl border p-4 bg-white">
                        <div className="font-medium mb-3">Media</div>
                        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                          {selected.media.map((m, i) =>
                            m.kind === "video" ? (
                              <video
                                key={`${m.url}-${i}`}
                                src={m.url}
                                controls
                                className="max-h-48 w-full rounded-lg border bg-black object-contain"
                              />
                            ) : (
                              <img
                                key={`${m.url}-${i}`}
                                src={m.url}
                                alt={m.name || "Property media"}
                                className="max-h-48 w-full rounded-lg border object-cover"
                              />
                            )
                          )}
                        </div>
                      </div>
                    ) : null}
                  </CardContent>
                </Card>

                <Card className="rounded-2xl shadow-sm">
                  <CardHeader>
                    <CardTitle>Choose property</CardTitle>
                    <CardDescription>Switch between saved properties.</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <Select value={selectedId} onValueChange={setSelectedId}>
                      <SelectTrigger>
                        <SelectValue placeholder="Select property" />
                      </SelectTrigger>
                      <SelectContent>
                        {enriched.map((p) => (
                          <SelectItem key={p.id} value={String(p.id)}>
                            {p.title}
                            {p.pending_review ? " (pending review)" : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <Dialog>
                      <DialogTrigger asChild>
                        <Button className="w-full" variant="outline">Recommended data fields</Button>
                      </DialogTrigger>
                      <DialogContent>
                        <DialogHeader>
                          <DialogTitle>Data fields to keep collecting</DialogTitle>
                        </DialogHeader>
                        <div className="space-y-2 text-sm text-slate-700">
                          <div>• Title deed / lease verification status</div>
                          <div>• Expected monthly rent</div>
                          <div>• Renovation budget needed</div>
                          <div>• Water / electricity reliability</div>
                          <div>• Road access in rainy season</div>
                          <div>• Broker credibility / seller urgency</div>
                          <div>• Nearby commercial demand drivers</div>
                          <div>• Historical asking-price changes</div>
                        </div>
                      </DialogContent>
                    </Dialog>
                  </CardContent>
                </Card>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
