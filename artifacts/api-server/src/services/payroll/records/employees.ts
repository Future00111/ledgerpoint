import { SensitiveAccessError, withPayrollAccess } from '../access/service';
import { requireSensitiveCreationCommand } from '../access/commandProtection';
import { requireReadOnlySensitiveStorage } from '../access/recordStorage';

function invalid(): never { throw new SensitiveAccessError('SENSITIVE_REQUEST_INVALID'); }
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const payrollNumberPattern = /^[A-Z0-9][A-Z0-9_-]{0,31}$/;
const controls = /[\u0000-\u001f\u007f-\u009f]/u;
const pageSize = 50;

export function parseEmployee(input: unknown) {
  if (!input || typeof input !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) invalid();
  const descriptors = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(input).length !== 4 || Object.keys(descriptors).sort().join(',') !== 'id,name,payroll_number,start_date' ||
      Object.values(descriptors).some(field => !('value' in field))) invalid();
  const { id, name, payroll_number, start_date } = input as Record<string, unknown>;
  if (typeof id !== 'string' || !idPattern.test(id) ||
      typeof name !== 'string' || controls.test(name) || !name.trim() || [...name.trim()].length > 120 ||
      typeof payroll_number !== 'string' || !payrollNumberPattern.test(payroll_number.trim().toUpperCase()) ||
      typeof start_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(start_date) ||
      start_date < '1900-01-01' || start_date > '2199-12-31') invalid();
  const date = new Date(start_date + 'T00:00:00Z');
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== start_date) invalid();
  return { id: id.toLowerCase(), name: name.trim(), payroll_number: payroll_number.trim().toUpperCase(), start_date };
}

export async function createPayrollEmployee(companyId: string, actorId: string, input: unknown) {
  const employee = parseEmployee(input);
  return withPayrollAccess({ company_id: companyId, actor_id: actorId, resource_company_id: companyId,
    resource_id: employee.id, action: 'payroll.prepare' }, async context => {
    await requireReadOnlySensitiveStorage(context, 'payroll_employees');
    await requireSensitiveCreationCommand(context, 'employee');
    const result = await context.query(
      'SELECT public.ledgerly_create_payroll_employee($1::uuid,$2::text,$3::uuid,$4::text,$5::text,$6::date) status',
      [context.companyId, context.actorId, employee.id, employee.name, employee.payroll_number, employee.start_date]);
    const status = result.rows[0]?.status;
    if (status === 'denied') throw new SensitiveAccessError('SENSITIVE_ACCESS_DENIED');
    if (status === 'conflict') throw new SensitiveAccessError('SENSITIVE_REQUEST_CONFLICT');
    if (result.rowCount !== 1 || (status !== 'created' && status !== 'replayed')) throw new SensitiveAccessError('SENSITIVE_OPERATION_UNAVAILABLE');
    return { employee, status };
  });
}

export async function listPayrollEmployees(companyId: string, actorId: string, after: unknown) {
  if (after !== undefined && (typeof after !== 'string' || !idPattern.test(after))) invalid();
  return withPayrollAccess({ company_id: companyId, actor_id: actorId, resource_company_id: companyId,
    resource_id: companyId, action: 'payroll.prepare' }, async context => {
    await requireReadOnlySensitiveStorage(context, 'payroll_employees');
    const { rows } = await context.query(`SELECT id, name, payroll_number, to_char(start_date,'YYYY-MM-DD') start_date
      FROM public.payroll_employees
      WHERE company_id=$1 AND ($2::uuid IS NULL OR id > $2::uuid)
      ORDER BY id LIMIT $3`, [context.companyId, after ?? null, pageSize + 1]);
    const employees = rows.slice(0, pageSize).map(parseEmployee);
    return { employees, next: rows.length > pageSize ? employees.at(-1)!.id : null };
  });
}
