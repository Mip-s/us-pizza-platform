// Closed faults (resolved / cancelled): a paged table; click a row for the full details + history.
import { Fragment, useState } from 'react';
import { PagedSection } from './Paged.jsx';
import { Timeline } from './FaultCard.jsx';
import { FaultPhotos } from './Photos.jsx';
import { duration, when, money, shortName, SOURCE } from './format.js';
import { t } from './i18n.js';

export const CLOSED_PERIODS = [14, 90, 365]; // days

export default function ClosedFaults({ items, outletById, typeById, technicians, days, onDays }) {
  const [openId, setOpenId] = useState(null);
  const techName = (id) => technicians.find((x) => x.id === id)?.name;
  const periodLabel = (d) => (d === 14 ? t('Last 14 days') : d === 90 ? t('Last 3 months') : t('Last 12 months'));

  return (
    <PagedSection
      id="mt-closed"
      title={t('Closed faults')}
      items={items}
      note={items.length === 1 ? t('1 fault') : t('{n} faults', { n: items.length })}
      actions={(
        <select className="period-select" value={days} onChange={(e) => onDays(Number(e.target.value))} aria-label={t('Period')}>
          {CLOSED_PERIODS.map((d) => <option key={d} value={d}>{periodLabel(d)}</option>)}
        </select>
      )}
      empty={<p className="muted">{t('Nothing closed in this period.')}</p>}
    >
      {(shown) => (
        <div className="table-wrap">
          <table className="grid-table closed-table">
            <thead>
              <tr>
                <th scope="col">#</th><th scope="col">{t('Outlet')}</th><th scope="col">{t('Equipment')}</th><th scope="col">{t('Reported')}</th>
                <th scope="col">{t('Time to fix')}</th><th scope="col">{t('On time')}</th><th scope="col">{t('Cost')}</th><th scope="col">{t('Outcome')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((x) => {
                const o = outletById[x.outlet_id];
                const fixed = x.status === 'resolved';
                const doneAt = x.fixed_at || x.resolved_at;
                const hours = fixed && doneAt ? (Date.parse(doneAt) - Date.parse(x.reported_at)) / 3600000 : null;
                const onTime = fixed && doneAt && x.sla_due_at ? Date.parse(doneAt) <= Date.parse(x.sla_due_at) : null;
                const isOpen = openId === x.id;
                const toggle = () => setOpenId(isOpen ? null : x.id);
                return (
                  <Fragment key={x.id}>
                    <tr className={`row-click ${isOpen ? 'is-open' : ''}`} onClick={toggle}>
                      <td className="muted nowrap">
                        <button type="button" className="row-toggle" aria-expanded={isOpen} aria-label={t('Details of fault #{no}', { no: x.fault_no })}
                          onClick={(e) => { e.stopPropagation(); toggle(); }}>
                          <span aria-hidden="true">{isOpen ? '▾' : '▸'}</span> {x.fault_no}
                        </button>
                      </td>
                      <th scope="row">{o ? <><span className="muted">{o.code}</span> {shortName(o.name)}</> : '–'}</th>
                      <td>
                        {x.assets?.label || typeById[x.asset_type]?.label || x.asset_type}
                        {x.urgency === 'urgent' && <span className="tag-urgent">{t('urgent')}</span>}
                        {x.reopened_count > 0 && <span className="tag-reopened">{t('reopened')}</span>}
                      </td>
                      <td className="nowrap">{when(x.reported_at)}</td>
                      <td className="nowrap">{hours == null ? '–' : duration(hours)}</td>
                      <td>{onTime == null ? '–' : onTime ? <span className="ok-text">{t('Yes')}</span> : <span className="late-text">{t('Late')}</span>}</td>
                      <td className="nowrap">{money(x.repair_cost)}</td>
                      <td className="outcome">{fixed ? x.resolution_notes : <span className="muted">{t('Cancelled: {reason}', { reason: x.cancelled_reason })}</span>}</td>
                    </tr>
                    {isOpen && (
                      <tr className="closed-detail">
                        <td colSpan={8}>
                          <dl className="facts">
                            <div className="facts-wide"><dt>{t("What's wrong?")}</dt><dd>{x.description}</dd></div>
                            <div><dt>{t('Reported')}</dt><dd>{when(x.reported_at)}{x.reporter_name ? ` ${t('by {name}', { name: x.reporter_name })}` : ''}{SOURCE[x.source] ? ` · ${t('via {source}', { source: t(SOURCE[x.source]) })}` : ''}</dd></div>
                            {x.sla_due_at && <div><dt>{t('Fix by')}</dt><dd>{when(x.sla_due_at)}</dd></div>}
                            {x.technician_id && <div><dt>{t('Technician')}</dt><dd>{techName(x.technician_id) || '–'}</dd></div>}
                            {x.arrived_at && <div><dt>{t('Arrived')}</dt><dd>{when(x.arrived_at)}</dd></div>}
                            {x.fixed_at && <div><dt>{t('Fixed')}</dt><dd>{when(x.fixed_at)}{x.repair_cost != null ? ` · ${money(x.repair_cost)}` : ''}</dd></div>}
                            {fixed && x.resolved_at && <div><dt>{t('Fix confirmed')}</dt><dd>{when(x.resolved_at)}</dd></div>}
                            {fixed && x.resolution_notes && <div className="facts-wide"><dt>{t('Work done')}</dt><dd>{x.resolution_notes}</dd></div>}
                            {!fixed && <div className="facts-wide"><dt>{t('Cancelled')}</dt><dd>{when(x.updated_at)}{x.cancelled_reason ? ` · ${x.cancelled_reason}` : ''}</dd></div>}
                          </dl>
                          <FaultPhotos faultId={x.id} />
                          <Timeline faultId={x.id} readOnly />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </PagedSection>
  );
}
