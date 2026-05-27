import {
  Text,
  Screen,
  ScrollView,
  Navigator,
  Button,
  DatePicker,
  Section,
  Stack,
  POSBlock,
  POSBlockRow,
  reactExtension,
  useApi,
} from '@shopify/ui-extensions-react/point-of-sale'
import React, { useCallback, useMemo, useRef, useState } from 'react'

// --- HELPER FUNCTIONS ---

// Returns "YYYY-MM-DD" in the device's local timezone
const formatIsoDateLocal = (d) => {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

const yesterdayIso = () => {
  const d = new Date()
  d.setDate(d.getDate() - 1)
  return formatIsoDateLocal(d)
}

const toIsoDate = (value) => {
  if (!value) return null
  if (typeof value === 'string') {
    const isoMatch = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (isoMatch) return isoMatch[0]
    const europeanMatch = value.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/)
    if (europeanMatch) {
      const [, dd, mm, yyyy] = europeanMatch
      return `${yyyy.padStart(4, '0')}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`
    }
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.getTime())) return formatIsoDateLocal(parsed)
    return null
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return formatIsoDateLocal(value)
  }
  return null
}

const fmtMoney = (amount, currency = 'EUR') => {
  if (amount == null) return '–'
  const num = Number(amount)
  if (Number.isNaN(num)) return String(amount)
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num)
}

// --- MAIN COMPONENT ---

const Modal = () => {
  const api = useApi()
  const session = api?.session?.currentSession

  const [tipsLoading, setTipsLoading] = useState(false)
  const [selectedDate, setSelectedDate] = useState(() => yesterdayIso())
  const datePickerVisibleState = useState(false)
  const [tipsTotal, setTipsTotal] = useState(null)
  const [error, setError] = useState('')
  const tipsRequestIdRef = useRef(0)

  // Derived session info
  const shopDomain = (api?.shop?.myshopifyDomain || session?.shopDomain || '')
  const locationGid = api?.device?.location?.id
  const locationId = locationGid
    ? locationGid.split('/').pop()
    : (session?.locationId ? String(session.locationId) : '')
  const currencyCode = api?.shop?.currencyCode || session?.currency || 'EUR'

  const selectedDateLabel = useMemo(() => {
    if (!selectedDate) return '–'
    const iso = toIsoDate(selectedDate)
    if (!iso) return selectedDate
    const [yyyy, mm, dd] = iso.split('-').map((part) => Number(part))
    const parsed = new Date(yyyy, mm - 1, dd)
    return parsed.toLocaleDateString(undefined, { dateStyle: 'medium' })
  }, [selectedDate])

  // --- API LOGIC ---

  function buildOrdersQuery({ startUTC, endUTC, locationId }) {
    const parts = []
    // We send strict UTC timestamps to the API to get a "rough bucket" of orders
    if (startUTC) parts.push(`created_at:>=${startUTC}`)
    if (endUTC) parts.push(`created_at:<${endUTC}`)
    parts.push(
      'source_name:pos',
      'financial_status:paid',
      '-is:test',
      '-cancelled_at:*'
    )
    if (locationId) parts.push(`location_id:${locationId}`)
    return parts.join(' ')
  }

  async function fetchTipsDirect({ startUTC, endUTC, locationId, targetLocalYMD }) {
    const GQL = `
      query OrdersTips($query: String!, $cursor: String) {
        orders(first: 250, query: $query, sortKey: CREATED_AT, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          nodes {
            createdAt
            totalTipReceivedSet { shopMoney { amount currencyCode } }
          }
        }
      }
    `
    const query = buildOrdersQuery({ startUTC, endUTC, locationId })

    let cursor = null
    let hasNext = true
    let tips = 0
    let currency = 'EUR'

    while (hasNext) {
      const res = await fetch('shopify:admin/api/graphql.json', {
        method: 'POST',
        body: JSON.stringify({ query: GQL, variables: { query, cursor } }),
      })
      
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw new Error(`Admin API HTTP ${res.status} ${text}`)
      }
      
      const json = await res.json().catch(() => ({}))
      if (json.errors) throw new Error(json.errors[0]?.message || 'GraphQL Error')

      const page = json?.data?.orders
      if (!page) break

      for (const o of page.nodes || []) {
        // API uses UTC windows; filter client-side to the exact local date
        const orderLocalYMD = formatIsoDateLocal(new Date(o.createdAt))
        if (orderLocalYMD !== targetLocalYMD) continue

        const m = o?.totalTipReceivedSet?.shopMoney
        if (m) {
          const amt = Number(m.amount || 0)
          if (!Number.isNaN(amt)) tips += amt
          currency = m.currencyCode || currency
        }
      }

      hasNext = !!page?.pageInfo?.hasNextPage
      cursor = page?.pageInfo?.endCursor || null
    }

    return { tips, currency }
  }

  const fetchTipsDirectForDate = useCallback(async (targetDate = selectedDate) => {
    const isoDate = toIsoDate(targetDate)
    if (!isoDate) {
      setError('Select a valid date.')
      return
    }

    const requestId = tipsRequestIdRef.current + 1
    tipsRequestIdRef.current = requestId
    setTipsLoading(true)
    setError('')

    try {
      if (!shopDomain) throw new Error('POS session missing shop domain.')

      const [y, m, d] = isoDate.split('-').map(Number)
      // Use local midnight boundaries so UTC window covers the full local day
      const localMidnight = new Date(y, m - 1, d, 0, 0, 0, 0)
      const localNextMidnight = new Date(y, m - 1, d + 1, 0, 0, 0, 0)
      const startUTC = localMidnight.toISOString()
      const endUTC = localNextMidnight.toISOString()

      const { tips, currency } = await fetchTipsDirect({
        startUTC,
        endUTC,
        locationId,
        targetLocalYMD: isoDate,
      })

      if (tipsRequestIdRef.current === requestId) {
        setTipsTotal(tips)
      }
    } catch (err) {
      const message = err?.message || String(err)
      if (tipsRequestIdRef.current === requestId) setError(message)
    } finally {
      if (tipsRequestIdRef.current === requestId) setTipsLoading(false)
    }
  }, [selectedDate, shopDomain, locationId])

  return (
    <Navigator>
      <Screen name="TipsOverview" title="Tips Overview">
        <ScrollView>
          <Section>
             <Text variant="headingLarge">Tips Overview</Text>
              <Text variant="body" color="TextSubdued">
                Refresh to view your total tips from Shopify.
              </Text>
          </Section>

          <Section>
              <Text variant="headingSmall">Pick a Date</Text>
              <DatePicker
                visibleState={datePickerVisibleState}
                onChange={(nextDate) => {
                  const normalized = toIsoDate(nextDate)
                  if (normalized) {
                    setSelectedDate(normalized)
                    datePickerVisibleState[1](false)
                    fetchTipsDirectForDate(normalized)
                  }
                }}
                selected={selectedDate}
                inputMode="spinner"
              />
          </Section> 
            
           <Section>
              <Button
                 type="primary" title="Choose date"
                onPress={() => datePickerVisibleState[1](true)}
              />
              <Text variant="body" color="TextSubdued" style={{ marginTop: 6 }}>
                Selected date: {selectedDateLabel}
              </Text>
          </Section>

          <Section>
            <Stack spacing={1}>
              <Text variant="headingSmall">Total Tips</Text>
              <POSBlock>
                <POSBlockRow>
                  <Stack spacing={0.5}>
                    <Text variant="headingLarge">
                      {tipsLoading ? 'Loading…' : fmtMoney(tipsTotal, currencyCode)}
                    </Text>
                  </Stack>
                </POSBlockRow>
              </POSBlock>
            </Stack>
          </Section>

          <Section>
              <Button
                type="primary" title={tipsLoading ? 'Refreshing…' : 'Refresh tips'}
                onPress={() => fetchTipsDirectForDate(selectedDate)}
                disabled={tipsLoading}
              />
              {error ? (
                <Text variant="body" color="TextCritical">
                  Last error: {error}
                </Text>
              ) : null}
          </Section>

        </ScrollView>
      </Screen>
    </Navigator>
  )
}

export default reactExtension('pos.home.modal.render', () => <Modal />)