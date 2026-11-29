import { useEffect, useState, useCallback } from 'react'
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
  Modal,
  TextInput,
  KeyboardAvoidingView,
  Platform,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import {
  ChevronLeft,
  Pause, Play, SkipForward, X, ArrowRight, UtensilsCrossed, MapPin,
} from 'lucide-react-native'
import { supabase } from '@/lib/supabase'
import { extractFunctionErrorMessage } from '@/lib/supabaseFunctionError'
import { useAuthStore } from '@/store/auth'
import { Colors, Fonts } from '@/constants/colors'
import { istToday, addDaysISO } from '@/lib/ist'
import BookingCalendar from '@/components/BookingCalendar'
import PlanDefaults from '@/components/PlanDefaults'

// ── Types ──────────────────────────────────────────────────────────────────

type SubData = {
  id: string
  status: string
  payment_method: string
  plan_name: string | null
  deliveries_remaining: number
  end_date: string | null
  pause_from: string | null
  pause_until: string | null
  meal_price_paise: number | null // coupon price per meal, else null (066)
  carried_meals: number // meals passed on by the plan this one renewed early (069)
  plans: { name: string; meals_total: number; days_per_week: number; base_price: number } | null
  subscription_addons: { addons: { price_per_meal: number } | null }[]
}

type UpcomingOrder = { id: string; delivery_date: string; meal_templates: { name: string } | null }

// ── Constants ──────────────────────────────────────────────────────────────

// All our food is vegetarian: no shellfish / egg allergies to pick, and the
// choice is only vegetarian ('none' = no restriction beyond that) or vegan —
// 'vegan' is what the kitchen sheets print. Allergies saved before stay shown.
const ALLERGENS = ['Peanuts', 'Dairy', 'Sesame', 'Soy', 'Nuts', 'Gluten']
const DIETARY_PREFS = [
  { value: 'none', label: 'Vegetarian' },
  { value: 'vegan', label: 'Vegan' },
] as const
const PROTEINS = ['Paneer', 'Tofu']
const BASES = ['Quinoa', 'Couscous', 'Rice', 'Pasta', 'Soba noodles']
const VEGGIES = ['Bell pepper', 'Mushroom', 'Broccoli', 'Onion']
const SPICES = ['Mild', 'Medium', 'Spicy'] as const
const DRESSINGS = [
  { label: 'Mixed in', value: 'mixed-in' },
  { label: 'On the side', value: 'on-the-side' },
] as const
// ── Helpers ────────────────────────────────────────────────────────────────

function fmt(paise: number) { return (paise / 100).toLocaleString('en-IN') }
function fmtDate(dateStr: string | null) {
  if (!dateStr) return '—'
  return new Date(dateStr + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

// ── Main screen ────────────────────────────────────────────────────────────

export default function PlanSettingsScreen() {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const { user } = useAuthStore()
  const [sub, setSub] = useState<SubData | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  const [pauseOpen, setPauseOpen] = useState(false)
  const [skipOpen, setSkipOpen] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [dietaryOpen, setDietaryOpen] = useState(false)

  const fetchSub = useCallback(async () => {
    if (!user) return
    const { data } = await supabase
      .from('subscriptions')
      .select('id, status, payment_method, plan_name, deliveries_remaining, end_date, pause_from, pause_until, meal_price_paise, carried_meals, plans ( name, meals_total, days_per_week, base_price ), subscription_addons ( addons ( price_per_meal ) )')
      .eq('user_id', user.id)
      .in('status', ['active', 'paused'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    setSub((data as unknown as SubData) ?? null)
  }, [user])

  useEffect(() => {
    setLoading(true)
    fetchSub().finally(() => setLoading(false))
  }, [fetchSub])

  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    await fetchSub()
    setRefreshing(false)
  }, [fetchSub])

  if (loading) {
    return <View style={s.loadingWrap}><ActivityIndicator size="large" color={Colors.primary} /></View>
  }

  if (!sub) {
    return (
      <View style={s.container}>
        <View style={[s.topBar, { paddingTop: insets.top + 8 }]}>
          <Pressable onPress={() => router.back()} hitSlop={12} style={s.backBtn}>
            <ChevronLeft size={22} color={Colors.text} />
          </Pressable>
          <Text style={s.topBarTitle}>Plan & settings</Text>
        </View>
        <View style={s.emptyWrap}>
          <Text style={s.emptyText}>No active subscription found.</Text>
        </View>
      </View>
    )
  }

  const planName = sub.plan_name || sub.plans?.name || 'Your Plan'
  const planMeals = sub.plans?.meals_total ?? 0
  // The wallet is the plan (079): meals left is how many default meals the
  // wallet pays for — an estimate, since extras use the same money.
  const remaining = Math.max(sub.deliveries_remaining, 0)
  const addonPerMeal = (sub.subscription_addons ?? []).reduce((s, a) => s + (a.addons?.price_per_meal ?? 0), 0)
  // A plan bought with a coupon costs its coupon meal price × meals (066).
  const totalAmount = (sub.meal_price_paise ? sub.meal_price_paise * planMeals : (sub.plans?.base_price ?? 0)) + addonPerMeal * planMeals

  async function handleResume() {
    if (!sub) return
    try {
      await supabase.functions.invoke('manage-subscription', {
        body: { action: 'resume', subscription_id: sub.id },
      })
      await fetchSub()
    } catch { /* silent — pull-to-refresh recovers */ }
  }

  const sharedActions = [
    { label: 'Skip a specific day',   Icon: SkipForward,     onPress: () => setSkipOpen(true) },
    { label: 'Edit dietary profile',  Icon: UtensilsCrossed, onPress: () => setDietaryOpen(true) },
    { label: 'Address book',          Icon: MapPin,          onPress: () => router.push('/(app)/addresses') },
  ]

  // A pause set for later: the plan stays Active until its first day (076).
  const pauseSetForLater = sub.status !== 'paused' && !!sub.pause_from

  const actions = sub.status === 'paused'
    ? [{ label: 'Resume deliveries', Icon: Play, onPress: handleResume }, ...sharedActions]
    : pauseSetForLater
      ? [{ label: 'Cancel pause', Icon: Play, onPress: handleResume }, ...sharedActions]
      : [{ label: 'Pause deliveries',  Icon: Pause, onPress: () => setPauseOpen(true) }, ...sharedActions]

  return (
    <View style={s.container}>
      <ScrollView
        contentContainerStyle={[s.scroll, { paddingTop: insets.top + 8, paddingBottom: 40 + insets.bottom }]}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.primary} />}
      >
        {/* Header */}
        <View style={s.topBar}>
          <Pressable onPress={() => router.back()} hitSlop={12} style={s.backBtn}>
            <ChevronLeft size={22} color={Colors.text} />
          </Pressable>
          <Text style={s.topBarTitle}>Plan & settings</Text>
        </View>

        {/* Plan card */}
        <View style={s.planCard}>
          <View style={s.planCardHeader}>
            <View style={s.planCardTop}>
              <Text style={s.planCardNameLight}>{planName}</Text>
              <View style={s.activeBadge}>
                <Text style={s.activeBadgeText}>{remaining <= 0 ? 'Finished' : sub.status === 'paused' ? 'Deliveries paused' : 'Active'}</Text>
              </View>
            </View>
            {sub.plans && (
              <Text style={s.planCardMetaLight}>
                {sub.plans.meals_total} meals' worth · ₹{fmt(totalAmount)}
              </Text>
            )}
          </View>
          <View style={s.planCardBody}>
            {sub.status === 'paused' && sub.pause_until && (
              <>
                <View style={s.metaRow}>
                  <Text style={s.metaLabel}>Deliveries paused</Text>
                  <Text style={s.metaValue}>{fmtDate(sub.pause_from)} – {fmtDate(sub.pause_until)}</Text>
                </View>
                <Text style={s.pauseNote}>Walk-ins are still open. You can resume deliveries anytime before then — see below.</Text>
              </>
            )}
            {pauseSetForLater && (
              <>
                <View style={s.metaRow}>
                  <Text style={s.metaLabel}>Pausing deliveries</Text>
                  <Text style={s.metaValue}>{fmtDate(sub.pause_from)} – {fmtDate(sub.pause_until)}</Text>
                </View>
                <Text style={s.pauseNote}>Your deliveries carry on until then, and walk-ins stay open throughout. You can cancel it below.</Text>
              </>
            )}
            <View>
              <View style={s.metaRow}>
                <Text style={s.metaLabel}>Meals left</Text>
                <Text style={s.metaValueGreen}>about {remaining}</Text>
              </View>
              <Text style={s.pauseNote}>
                Your wallet pays for about {remaining} default meal{remaining === 1 ? '' : 's'}. Add-ons and extra portions use it faster.
              </Text>
            </View>
          </View>
        </View>

        {/* Default meal, delivery days and dishes (080) */}
        <PlanDefaults subId={sub.id} onChanged={fetchSub} />

        {/* Actions */}
        <View style={s.actionCard}>
          {actions.map(({ label, Icon, onPress }, i) => (
            <Pressable
              key={label}
              style={({ pressed }) => [s.actionRow, i < actions.length - 1 && s.actionRowBorder, pressed && s.rowPressed]}
              onPress={onPress}
            >
              <Icon size={18} color={Colors.text} />
              <Text style={[s.actionLabel, { flex: 1 }]}>{label}</Text>
              <ArrowRight size={15} color={Colors.textLight} />
            </Pressable>
          ))}
          <Pressable
            style={({ pressed }) => [s.actionRow, pressed && s.rowPressedDanger]}
            onPress={() => setCancelOpen(true)}
          >
            <X size={18} color={Colors.danger} />
            <Text style={[s.actionLabel, { color: Colors.danger }]}>Cancel subscription</Text>
          </Pressable>
        </View>
      </ScrollView>

      <PauseModal      visible={pauseOpen}       subId={sub.id} onClose={() => setPauseOpen(false)}       onDone={() => { setPauseOpen(false);      fetchSub() }} />
      <SkipModal       visible={skipOpen}        subId={sub.id} userId={user!.id} onClose={() => setSkipOpen(false)}        onDone={() => { setSkipOpen(false);       fetchSub() }} />
      <CancelModal     visible={cancelOpen}      subId={sub.id} onClose={() => setCancelOpen(false)}      onDone={() => { setCancelOpen(false);     fetchSub() }} />
      <DietaryModal    visible={dietaryOpen}     userId={user!.id} onClose={() => setDietaryOpen(false)}  onDone={() => setDietaryOpen(false)} />
    </View>
  )
}

// ── PauseModal ─────────────────────────────────────────────────────────────

function PauseModal({ visible, subId, onClose, onDone }: {
  visible: boolean; subId: string; onClose: () => void; onDone: () => void
}) {
  const insets = useSafeAreaInsets()
  const [start, setStart] = useState<string | null>(null)
  const [end, setEnd] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const minDate = addDaysISO(istToday(), 1)
  const dayCount = start && end
    ? Math.round((new Date(end + 'T00:00:00Z').getTime() - new Date(start + 'T00:00:00Z').getTime()) / 86400000) + 1
    : 0

  async function handlePause() {
    if (!start || !end) return
    setSaving(true); setError('')
    try {
      const { error } = await supabase.functions.invoke('manage-subscription', {
        body: { action: 'pause', subscription_id: subId, pause_from: start, pause_until: end },
      })
      if (error) { setError(await extractFunctionErrorMessage(error, 'Something went wrong. Please try again.')); return }
      onDone()
    } catch { setError('Something went wrong. Please try again.') }
    finally { setSaving(false) }
  }

  function reset() { setStart(null); setEnd(null); setError(''); onClose() }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={reset}>
      <View style={m.overlay}>
        <View style={[m.sheet, { paddingBottom: 32 + insets.bottom }]}>
          <View style={m.handle} />
          <SheetHeader title="Pause deliveries" onClose={reset} />
          <Text style={m.stepLabel}>Pick the days you don't want deliveries</Text>

          {visible && (
            <BookingCalendar
              mode="range"
              minDate={minDate}
              start={start}
              end={end}
              onChange={(s, e) => { setStart(s); setEnd(e) }}
            />
          )}

          {start && end ? (
            <Text style={m.stepSub}>
              Pause {fmtDate(start)} → {fmtDate(end)} · {dayCount} {dayCount === 1 ? 'day' : 'days'}
            </Text>
          ) : (
            <Text style={m.calendarNote}>Tap a start date, then an end date. No limit — pause as long as you need. You can still walk in and eat or take away anytime.</Text>
          )}
          <Text style={m.calendarNote}>You can resume deliveries early anytime from Plan Settings.</Text>

          {error ? <Text style={m.errorText}>{error}</Text> : null}
          <Pressable style={[m.btn, { marginTop: 8 }, (!start || !end || saving) && m.btnDisabled]} disabled={!start || !end || saving} onPress={handlePause}>
            {saving ? <ActivityIndicator size="small" color="#fff" /> : <Text style={m.btnText}>Confirm pause</Text>}
          </Pressable>
        </View>
      </View>
    </Modal>
  )
}

// ── SkipModal ──────────────────────────────────────────────────────────────

function SkipModal({ visible, subId, userId, onClose, onDone }: {
  visible: boolean; subId: string; userId: string; onClose: () => void; onDone: () => void
}) {
  const insets = useSafeAreaInsets()
  const [orders, setOrders] = useState<UpcomingOrder[]>([])
  const [loadingOrders, setLoadingOrders] = useState(false)
  const [aheadDays, setAheadDays] = useState<string[]>([])
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const todayStr = istToday()
  const maxDate = addDaysISO(todayStr, 14)

  useEffect(() => {
    if (!visible) return
    setLoadingOrders(true)
    setSelectedDate(null)
    Promise.all([
      supabase.from('orders')
        .select('id, delivery_date, meal_templates ( name )')
        .eq('subscription_id', subId)
        .gte('delivery_date', todayStr).lte('delivery_date', maxDate)
        .in('status', ['scheduled', 'confirmed'])
        .order('delivery_date'),
      supabase.from('orders').select('delivery_date')
        .eq('subscription_id', subId).gte('delivery_date', todayStr).lte('delivery_date', maxDate),
      supabase.from('subscription_schedule').select('day_of_week').eq('subscription_id', subId),
      supabase.from('subscriptions').select('no_delivery_days, pause_from, pause_until').eq('id', subId).maybeSingle(),
      supabase.rpc('menu_published_until'),
    ]).then(([live, any, sched, subRow, pub]) => {
      setOrders((live.data as unknown as UpcomingOrder[]) ?? [])
      const taken = new Set(((any.data ?? []) as { delivery_date: string }[]).map((o) => o.delivery_date))
      const days = ((sched.data ?? []) as { day_of_week: string }[]).map((r) => r.day_of_week)
      const s = subRow.data as { no_delivery_days: boolean | null; pause_from: string | null; pause_until: string | null } | null
      const published = (pub.data as string | null) ?? todayStr
      const out: string[] = []
      for (let d = addDaysISO(published, 1); d <= maxDate; d = addDaysISO(d, 1)) {
        if (taken.has(d)) continue
        if (s?.pause_from && s?.pause_until && d >= s.pause_from && d <= s.pause_until) continue
        const dow = new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })
        const delivers = days.length > 0 ? days.includes(dow) : !s?.no_delivery_days && dow !== 'Sun'
        if (delivers) out.push(d)
      }
      setAheadDays(out)
      setLoadingOrders(false)
    })
  }, [visible, subId])

  const orderDates = new Set(orders.map((o) => o.delivery_date))
  // Days the plan delivers but whose meals aren't made yet (next week, before
  // Sunday's run) can be skipped too — the skip is saved and kept (108).
  const aheadDates = new Set(aheadDays)
  const selectedOrder = orders.find((o) => o.delivery_date === selectedDate) ?? null

  async function handleSkip() {
    if (!selectedDate) return
    setSaving(true); setError('')
    try {
      const { error } = await supabase.functions.invoke('manage-subscription', {
        body: { action: 'skip', subscription_id: subId, delivery_date: selectedDate },
      })
      if (error) throw error
      onDone()
    } catch { setError('Something went wrong. Please try again.') }
    finally { setSaving(false) }
  }

  function reset() { setSelectedDate(null); setError(''); onClose() }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={reset}>
      <View style={m.overlay}>
        <View style={[m.sheet, { paddingBottom: 32 + insets.bottom }]}>
          <View style={m.handle} />
          <SheetHeader title="Skip a delivery" onClose={reset} />
          <Text style={m.stepLabel}>Select a day to skip</Text>
          {loadingOrders ? (
            <ActivityIndicator size="small" color={Colors.primary} style={{ marginVertical: 24 }} />
          ) : orders.length === 0 && aheadDays.length === 0 ? (
            <Text style={m.emptyText}>No upcoming deliveries in the next 14 days.</Text>
          ) : (
            <>
              {visible && (
                <BookingCalendar
                  mode="single"
                  minDate={todayStr}
                  maxDate={maxDate}
                  isDayEnabled={(iso) => orderDates.has(iso) || aheadDates.has(iso)}
                  value={selectedDate}
                  onChange={setSelectedDate}
                />
              )}
              <Text style={m.calendarNote}>
                {selectedOrder
                  ? `${fmtDate(selectedOrder.delivery_date)} · ${selectedOrder.meal_templates?.name ?? '—'}`
                  : selectedDate && aheadDates.has(selectedDate)
                    ? `${fmtDate(selectedDate)} · next week's menu — your skip is saved now`
                    : 'Only your delivery days can be skipped.'}
              </Text>
            </>
          )}
          {error ? <Text style={m.errorText}>{error}</Text> : null}
          <Pressable style={[m.btn, { marginTop: 8 }, (!selectedDate || saving) && m.btnDisabled]} disabled={!selectedDate || saving} onPress={handleSkip}>
            {saving ? <ActivityIndicator size="small" color="#fff" /> : <Text style={m.btnText}>Skip this delivery</Text>}
          </Pressable>
        </View>
      </View>
    </Modal>
  )
}

// ── CancelModal ────────────────────────────────────────────────────────────

function CancelModal({ visible, subId, onClose, onDone }: {
  visible: boolean; subId: string; onClose: () => void; onDone: () => void
}) {
  const [saving, setSaving] = useState(false)

  async function handleCancel() {
    setSaving(true)
    try {
      await supabase.functions.invoke('manage-subscription', {
        body: { action: 'cancel', subscription_id: subId },
      })
      onDone()
    } finally { setSaving(false) }
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={m.centreOverlay}>
        <View style={m.centreCard}>
          <Text style={m.centreTitle}>Cancel subscription?</Text>
          <Text style={m.centreBody}>
            All upcoming deliveries will be cancelled. Contact support to reinstate.
          </Text>
          <View style={{ flexDirection: 'row', gap: 12, marginTop: 4 }}>
            <Pressable style={[m.btn, m.btnGhost, { flex: 1 }]} onPress={onClose}>
              <Text style={m.btnGhostText}>Keep it</Text>
            </Pressable>
            <Pressable style={[m.btn, m.btnDanger, { flex: 1 }]} onPress={handleCancel} disabled={saving}>
              {saving ? <ActivityIndicator size="small" color="#fff" /> : <Text style={m.btnText}>Cancel plan</Text>}
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  )
}

// ── DietaryModal ───────────────────────────────────────────────────────────

function DietaryModal({ visible, userId, onClose, onDone }: {
  visible: boolean; userId: string; onClose: () => void; onDone: () => void
}) {
  const insets = useSafeAreaInsets()
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [allergens, setAllergens] = useState<string[]>([])
  const [dietaryPref, setDietaryPref] = useState('none')
  const [proteinPref, setProteinPref] = useState<string[]>([])
  const [baseAvoidance, setBaseAvoidance] = useState<string[]>([])
  const [veggieAvoidance, setVeggieAvoidance] = useState<string[]>([])
  const [spice, setSpice] = useState('')
  const [dressing, setDressing] = useState('')
  const [freeText, setFreeText] = useState('')

  useEffect(() => {
    if (!visible) return
    setLoading(true)
    supabase.from('dietary_profiles').select('*').eq('user_id', userId).maybeSingle()
      .then(({ data }) => {
        if (data) {
          setAllergens(data.allergens ?? [])
          setDietaryPref(data.dietary_preference === 'vegan' ? 'vegan' : 'none')
          setProteinPref(data.protein_preference ?? [])
          setBaseAvoidance(data.base_avoidance ?? [])
          setVeggieAvoidance(data.veggie_avoidance ?? [])
          setSpice(data.spice_preference ?? '')
          setDressing(data.dressing_preference ?? '')
          setFreeText(data.free_text ?? '')
        }
        setLoading(false)
      })
  }, [visible, userId])

  function toggle(arr: string[], val: string, setter: (v: string[]) => void) {
    setter(arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val])
  }

  async function handleSave() {
    setSaving(true); setError('')
    try {
      const { error: err } = await supabase.from('dietary_profiles').upsert({
        user_id: userId, allergens, dietary_preference: dietaryPref,
        protein_preference: proteinPref, base_avoidance: baseAvoidance,
        veggie_avoidance: veggieAvoidance, spice_preference: spice,
        dressing_preference: dressing, free_text: freeText,
      }, { onConflict: 'user_id' })
      if (err) throw err
      onDone()
    } catch { setError('Could not save. Please try again.') }
    finally { setSaving(false) }
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={m.overlay}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, justifyContent: 'flex-end' }}>
          <View style={[m.sheet, { maxHeight: '90%', flex: 1, paddingBottom: 32 + insets.bottom }]}>
            <View style={m.handle} />
            <SheetHeader title="Dietary preferences" onClose={onClose} />
            {loading ? (
              <ActivityIndicator size="small" color={Colors.primary} style={{ marginVertical: 24 }} />
            ) : (
              <ScrollView showsVerticalScrollIndicator={false} style={{ flex: 1 }}>
                <DietSection title="Allergies">
                  <PillRow options={[...ALLERGENS, ...allergens.filter((a) => !ALLERGENS.includes(a))]} selected={allergens} onToggle={(v) => toggle(allergens, v, setAllergens)} />
                </DietSection>
                <DietSection title="Dietary preference">
                  {DIETARY_PREFS.map((opt) => (
                    <Pressable key={opt.value} style={m.radioRow} onPress={() => setDietaryPref(opt.value)}>
                      <View style={[m.radio, dietaryPref === opt.value && m.radioActive]}>
                        {dietaryPref === opt.value && <View style={m.radioDot} />}
                      </View>
                      <Text style={m.radioLabel}>{opt.label}</Text>
                    </Pressable>
                  ))}
                </DietSection>
                <DietSection title="Protein preference">
                  <PillRow options={PROTEINS} selected={proteinPref} onToggle={(v) => toggle(proteinPref, v, setProteinPref)} />
                </DietSection>
                <DietSection title="Bases to avoid">
                  <PillRow options={BASES} selected={baseAvoidance} onToggle={(v) => toggle(baseAvoidance, v, setBaseAvoidance)} />
                </DietSection>
                <DietSection title="Vegetables to skip">
                  <PillRow options={VEGGIES} selected={veggieAvoidance} onToggle={(v) => toggle(veggieAvoidance, v, setVeggieAvoidance)} />
                </DietSection>
                <DietSection title="Spice level">
                  {SPICES.map((opt) => (
                    <Pressable key={opt} style={m.radioRow} onPress={() => setSpice(opt.toLowerCase())}>
                      <View style={[m.radio, spice === opt.toLowerCase() && m.radioActive]}>
                        {spice === opt.toLowerCase() && <View style={m.radioDot} />}
                      </View>
                      <Text style={m.radioLabel}>{opt}</Text>
                    </Pressable>
                  ))}
                </DietSection>
                <DietSection title="Dressing">
                  {DRESSINGS.map(({ label, value }) => (
                    <Pressable key={value} style={m.radioRow} onPress={() => setDressing(value)}>
                      <View style={[m.radio, dressing === value && m.radioActive]}>
                        {dressing === value && <View style={m.radioDot} />}
                      </View>
                      <Text style={m.radioLabel}>{label}</Text>
                    </Pressable>
                  ))}
                </DietSection>
                <DietSection title="Anything else?">
                  <TextInput
                    style={m.textarea}
                    placeholder="Any other preferences or notes"
                    value={freeText}
                    onChangeText={setFreeText}
                    multiline
                    maxLength={250}
                    placeholderTextColor={Colors.textLight}
                    textAlignVertical="top"
                  />
                </DietSection>
                {error ? <Text style={[m.errorText, { marginHorizontal: 16, marginBottom: 8 }]}>{error}</Text> : null}
              </ScrollView>
            )}
            <Pressable style={[m.btn, m.btnSaveRow, (saving || loading) && m.btnDisabled]} disabled={saving || loading} onPress={handleSave}>
              {saving ? <ActivityIndicator size="small" color="#fff" /> : <Text style={m.btnText}>Save preferences</Text>}
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  )
}

// ── Shared sub-components ──────────────────────────────────────────────────

function SheetHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <View style={m.sheetHeader}>
      <Text style={m.sheetTitle}>{title}</Text>
      <Pressable onPress={onClose} hitSlop={12}><X size={20} color={Colors.textMuted} /></Pressable>
    </View>
  )
}

function DietSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={{ marginBottom: 20, paddingHorizontal: 16 }}>
      <Text style={{ fontFamily: Fonts.headingSemi, fontSize: 14, color: Colors.text, marginBottom: 10 }}>{title}</Text>
      {children}
    </View>
  )
}

function PillRow({ options, selected, onToggle }: { options: string[]; selected: string[]; onToggle: (v: string) => void }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {options.map((opt) => {
        const active = selected.includes(opt)
        return (
          <Pressable key={opt} style={[m.pill, active && m.pillActive]} onPress={() => onToggle(opt)}>
            <Text style={[m.pillText, active && m.pillTextActive]}>{opt}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

// ── Styles ─────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  loadingWrap: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: Colors.background },
  scroll: { paddingHorizontal: 16, paddingBottom: 40 },

  topBar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 12 },
  backBtn: { padding: 2 },
  topBarTitle: { fontFamily: Fonts.heading, fontSize: 20, color: Colors.text },

  emptyWrap: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 32 },
  emptyText: { fontFamily: Fonts.body, fontSize: 14, color: Colors.textMuted },

  planCard: {
    backgroundColor: '#fff', borderRadius: 16, overflow: 'hidden', marginBottom: 16,
    shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 3, elevation: 1,
  },
  planCardHeader: { backgroundColor: Colors.primary, paddingHorizontal: 16, paddingVertical: 16 },
  planCardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  planCardNameLight: { fontFamily: Fonts.heading, fontSize: 18, color: '#fff' },
  planCardMetaLight: { fontFamily: Fonts.body, fontSize: 13, color: Colors.primaryMid, marginTop: 4 },
  activeBadge: { backgroundColor: Colors.accent, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 4 },
  activeBadgeText: { fontFamily: Fonts.bodyBold, fontSize: 11, color: Colors.text },
  planCardBody: { paddingHorizontal: 16, paddingVertical: 16, gap: 14 },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  metaLabel: { fontFamily: Fonts.body, fontSize: 13, color: Colors.textMuted },
  metaValue: { fontFamily: Fonts.bodyMed, fontSize: 13, color: Colors.text },
  metaValueGreen: { fontFamily: Fonts.bodyBold, fontSize: 13, color: Colors.primary },
  pauseNote: { fontFamily: Fonts.body, fontSize: 12, color: Colors.textMuted, marginTop: -2, marginBottom: 6 },
  progressTrack: { height: 10, backgroundColor: Colors.border, borderRadius: 999, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: Colors.primary, borderRadius: 999 },

  actionCard: {
    backgroundColor: '#fff', borderRadius: 16, overflow: 'hidden',
    shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 3, elevation: 1,
  },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 16, minHeight: 56 },
  actionRowBorder: { borderBottomWidth: 1, borderBottomColor: Colors.borderFaint },
  actionLabel: { fontFamily: Fonts.body, fontSize: 14, color: Colors.text },
  rowPressed: { backgroundColor: Colors.hover },
  rowPressedDanger: { backgroundColor: Colors.dangerLight },
})

const m = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 16, paddingBottom: 32 },
  handle: { width: 40, height: 4, backgroundColor: Colors.border, borderRadius: 999, alignSelf: 'center', marginBottom: 12 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 },
  sheetTitle: { fontFamily: Fonts.heading, fontSize: 18, color: Colors.text },
  stepLabel: { fontFamily: Fonts.bodyMed, fontSize: 14, color: Colors.text, marginBottom: 12 },
  stepSub: { fontFamily: Fonts.body, fontSize: 13, color: Colors.textMuted, marginBottom: 12 },
  calendarNote: { fontFamily: Fonts.body, fontSize: 12, color: Colors.textLight, marginTop: 4, marginBottom: 12 },
  emptyText: { fontFamily: Fonts.body, fontSize: 14, color: Colors.textMuted, textAlign: 'center', marginVertical: 24 },
  errorText: { fontFamily: Fonts.body, fontSize: 13, color: Colors.danger, marginBottom: 12 },
  btn: {
    backgroundColor: Colors.primary, borderRadius: 999, paddingVertical: 15,
    alignItems: 'center', justifyContent: 'center', minHeight: 52,
  },
  btnDisabled: { opacity: 0.4 },
  btnGhost: { backgroundColor: Colors.primaryLight },
  btnDanger: { backgroundColor: Colors.danger },
  btnSaveRow: { marginHorizontal: 16, marginTop: 8 },
  btnText: { fontFamily: Fonts.bodySemi, fontSize: 15, color: '#fff' },
  btnGhostText: { fontFamily: Fonts.bodySemi, fontSize: 15, color: Colors.primary },
  selectRow: {
    flexDirection: 'row', alignItems: 'center', padding: 14, borderRadius: 14,
    borderWidth: 1.5, borderColor: Colors.border, backgroundColor: '#fff',
  },
  selectRowActive: { borderColor: Colors.primary, backgroundColor: Colors.primaryLight },
  selectRowCurrent: { opacity: 0.5 },
  selectRowTitle: { fontFamily: Fonts.bodyBold, fontSize: 14, color: Colors.text },
  selectRowSub: { fontFamily: Fonts.body, fontSize: 12, color: Colors.textMuted, marginTop: 2 },
  planPrice: { fontFamily: Fonts.heading, fontSize: 16, color: Colors.text },
  currentBadge: { fontFamily: Fonts.bodySemi, fontSize: 10, color: Colors.primary },
  radio: {
    width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: Colors.border,
    alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff',
  },
  radioActive: { borderColor: Colors.primary },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: Colors.primary },
  radioRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 10 },
  radioLabel: { fontFamily: Fonts.body, fontSize: 14, color: Colors.text },
  centreOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  centreCard: { backgroundColor: '#fff', borderRadius: 24, padding: 24, width: '100%', maxWidth: 320 },
  centreTitle: { fontFamily: Fonts.heading, fontSize: 18, color: Colors.text, marginBottom: 8 },
  centreBody: { fontFamily: Fonts.body, fontSize: 14, color: Colors.textMuted, marginBottom: 20, lineHeight: 20 },
  pill: {
    paddingHorizontal: 14, paddingVertical: 9, borderRadius: 999,
    borderWidth: 1.5, borderColor: Colors.border, backgroundColor: '#fff',
  },
  pillActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  pillText: { fontFamily: Fonts.bodySemi, fontSize: 13, color: Colors.textMuted },
  pillTextActive: { color: '#fff' },
  textarea: {
    backgroundColor: '#fff', borderWidth: 1.5, borderColor: Colors.border, borderRadius: 12,
    padding: 14, fontFamily: Fonts.body, fontSize: 14, color: Colors.text, minHeight: 80,
  },
  // Change plan charge breakdown
  chargeBreakdown: {
    backgroundColor: Colors.primaryLight, borderRadius: 14, padding: 16, marginBottom: 12,
    borderWidth: 1, borderColor: Colors.primary + '40',
  },
  chargeLabel: { fontFamily: Fonts.bodySemi, fontSize: 11, color: Colors.textLight, textTransform: 'uppercase', letterSpacing: 1, marginBottom: 10 },
  chargeRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  chargeItem: { fontFamily: Fonts.body, fontSize: 13, color: Colors.textMuted },
  chargeValue: { fontFamily: Fonts.bodyBold, fontSize: 13, color: Colors.text },
  chargeTotalRow: { borderTopWidth: 1, borderTopColor: Colors.border, marginTop: 6, paddingTop: 10 },
  chargeTotalLabel: { fontFamily: Fonts.bodyBold, fontSize: 14, color: Colors.text },
  chargeTotalValue: { fontFamily: Fonts.heading, fontSize: 18, color: Colors.primary },
  chargeNote: { fontFamily: Fonts.body, fontSize: 12, color: Colors.textMuted, marginTop: 8 },
})
