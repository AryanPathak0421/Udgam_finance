import { useEffect, useState } from 'react';
import { api } from '../../../api/client.js';
import { useEmployeeApp } from '../EmployeeAppContext.jsx';
import Icon from '../../../components/Icon.jsx';

export default function EmployeeHolidays() {
  const { t } = useEmployeeApp();
  const [holidays, setHolidays] = useState([]);
  const [loading, setLoading] = useState(true);
  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState(currentYear);
  const yearOptions = [currentYear - 1, currentYear, currentYear + 1, currentYear + 2];

  useEffect(() => {
    setLoading(true);
    api.employeeApp.holidays({ year })
      .then((res) => setHolidays(res.items || []))
      .catch((err) => console.error(err))
      .finally(() => setLoading(false));
  }, [year]);

  return (
    <div className="emp-page-container">
      <div className="emp-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 6 }}>
          <h2 style={{ fontSize: '1.15rem', fontWeight: 800, margin: 0, color: 'var(--emp-text)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <Icon name="calendar" size={20} style={{ color: 'var(--emp-primary)' }} />
            <span>Company Holiday Calendar</span>
          </h2>
          <select
            aria-label="Select holiday year"
            className="emp-select"
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
            style={{ width: 'auto', padding: '5px 10px', fontSize: '0.84rem', fontWeight: 700 }}
          >
            {yearOptions.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        </div>
        <p style={{ fontSize: '0.8rem', color: 'var(--emp-text-muted)', margin: 0 }}>
          Official paid company holidays and festival leaves across all branches ({year}).
        </p>
      </div>

      {loading ? (
        <div style={{ textAlign: 'center', padding: '30px', color: 'var(--emp-text-muted)' }}>Loading holidays...</div>
      ) : holidays.length === 0 ? (
        <div className="emp-card" style={{ textAlign: 'center', padding: '36px', color: 'var(--emp-text-muted)' }}>
          <div style={{ color: 'var(--emp-text-muted)', marginBottom: 8 }}><Icon name="calendar" size={36} /></div>
          <div style={{ fontWeight: 600 }}>No holidays recorded for {year}</div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {holidays.map((h) => {
            const dateObj = new Date(h.date);
            const isUpcoming = dateObj >= new Date();

            return (
              <div
                key={h.id || h.date}
                className="emp-card"
                style={{
                  margin: 0,
                  padding: 12,
                  borderLeft: isUpcoming ? '4px solid var(--emp-primary)' : '4px solid var(--emp-border)',
                  background: isUpcoming ? 'rgba(37, 99, 235, 0.04)' : 'var(--emp-card-bg)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <div style={{ fontWeight: 800, fontSize: '1rem', color: 'var(--emp-text)' }}>
                      {h.name}
                    </div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--emp-text-muted)', marginTop: 2 }}>
                      {dateObj.toLocaleDateString('en-IN', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
                    </div>
                  </div>

                  <div>
                    <span className={`emp-badge ${isUpcoming ? 'emp-badge-info' : 'emp-badge-warning'}`}>
                      {isUpcoming ? 'Upcoming' : 'Past'}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

