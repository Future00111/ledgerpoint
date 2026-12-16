const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const payrollNumber = /^[A-Z0-9][A-Z0-9_-]{0,31}$/;
const fields = ['id', 'name', 'payroll_number', 'start_date'];
const exact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).sort().join() === keys.join();

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > '2199-12-31') return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function employee(value) {
  if (!exact(value, fields) || typeof value.id !== 'string' || !uuid.test(value.id) ||
      typeof value.name !== 'string' || value.name !== value.name.trim() || !value.name ||
      [...value.name].length > 120 || /[\u0000-\u001f\u007f-\u009f]/u.test(value.name) ||
      typeof value.payroll_number !== 'string' || !payrollNumber.test(value.payroll_number) || !validDate(value.start_date)) {
    throw new Error('Invalid employee record.');
  }
  return value;
}

export function buildEmployeeIntent(id, form) {
  return Object.freeze(employee({ id, name:form.name.trim(), payroll_number:form.payroll_number.trim().toUpperCase(),
    start_date:form.start_date }));
}

async function request(company, signal, { intent, after } = {}) {
  if (typeof company !== 'string' || !uuid.test(company)) throw new Error('Invalid company.');
  const path = '/api/companies/' + company + '/payroll-employees' + (after ? '?after=' + encodeURIComponent(after) : '');
  const options = { signal, credentials:'same-origin', cache:'no-store', redirect:'error' };
  if (intent) Object.assign(options, { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(intent) });
  const response = await fetch(path, options);
  if (!response.ok) {
    const error = Object.assign(new Error('Employee request failed.'), { status:response.status });
    if (response.status === 409 || response.status === 400) {
      try { error.code = (await response.json())?.code; } catch { /* Unverified response stays uncertain. */ }
    }
    throw error;
  }
  return { data:await response.json(), status:response.status };
}

export const employeeClient = {
  async list(company, after, signal) {
    const { data, status } = await request(company, signal, { after });
    if (status !== 200 || !exact(data, ['employees', 'next']) || !Array.isArray(data.employees) ||
        data.employees.length > 50) throw new Error('Invalid employee list.');
    const employees = data.employees.map(employee);
    if (employees.some((row, index) => row.id <= (employees[index - 1]?.id ?? after ?? '')) ||
        (data.next !== null && (employees.length !== 50 || data.next !== employees.at(-1)?.id))) {
      throw new Error('Invalid employee page.');
    }
    return { employees, next:data.next };
  },
  async create(company, input, signal) {
    const intent = employee(input);
    const { data, status } = await request(company, signal, { intent });
    if (!exact(data, ['employee', 'status']) ||
        !((status === 201 && data.status === 'created') || (status === 200 && data.status === 'replayed'))) {
      throw new Error('Employee save could not be verified.');
    }
    const row = employee(data.employee);
    if (fields.some(field => row[field] !== intent[field])) throw new Error('Employee save could not be verified.');
    return row;
  },
};
