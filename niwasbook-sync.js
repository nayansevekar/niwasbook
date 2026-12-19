// niwasbook-sync.js
const SUPABASE_URL = 'https://wdczkkbebxbfbklpxbev.supabase.co';
const SUPABASE_KEY = 'sb_publishable_3BIlqKxDjNMKmJoOXiRoTg_txOFSeRx';

const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

// Helper: normalize Indian phone numbers to +91XXXXXXXXXX
function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  return `+${digits}`;
}

// 1. OWNER: Send Room Invitation by Phone Number
async function sendTenantInvite({ ownerId, ownerName, propertyName, roomNumber, bedLabel, tenantPhone, monthlyRent }) {
  const cleanPhone = normalizePhone(tenantPhone);
  const { data, error } = await sb.from('invitations').insert([{
    owner_id: ownerId,
    owner_name: ownerName || 'Owner',
    property_name: propertyName,
    room_number: roomNumber,
    bed_label: bedLabel || '',
    tenant_phone: cleanPhone,
    monthly_rent: Number(monthlyRent),
    status: 'pending'
  }]).select().single();

  if (error) throw error;
  return data;
}

// 2. TENANT: Fetch Pending Invitations for Logged-in Phone
async function getPendingInvites(tenantPhone) {
  const cleanPhone = normalizePhone(tenantPhone);
  const { data, error } = await sb
    .from('invitations')
    .select('*')
    .eq('tenant_phone', cleanPhone)
    .eq('status', 'pending')
    .order('created_at', { ascending: false });

  if (error) throw error;
  return data || [];
}

// 3. TENANT: Accept or Reject Invitation
async function respondToInvite(invite, action, tenantId) {
  // action = 'accepted' or 'rejected'
  const { error: invErr } = await sb
    .from('invitations')
    .update({ status: action })
    .eq('id', invite.id);
  if (invErr) throw invErr;

  if (action === 'accepted') {
    const { data: tenancy, error: tenErr } = await sb.from('tenancies').insert([{
      invitation_id: invite.id,
      owner_id: invite.owner_id,
      tenant_id: tenantId,
      tenant_phone: invite.tenant_phone,
      property_name: invite.property_name,
      room_number: invite.room_number,
      bed_label: invite.bed_label,
      monthly_rent: invite.monthly_rent,
      status: 'active'
    }]).select().single();
    if (tenErr) throw tenErr;
    return tenancy;
  }
  return null;
}

// 4. REAL-TIME: Listen for new invites on Tenant's phone
function watchTenantInvites(tenantPhone, onUpdate) {
  const cleanPhone = normalizePhone(tenantPhone);
  return sb
    .channel('tenant-invites')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'invitations', filter: `tenant_phone=eq.${cleanPhone}` },
      async () => {
        const pending = await getPendingInvites(cleanPhone);
        onUpdate(pending);
      }
    )
    .subscribe();
}

// 5. TENANT / OWNER: Request Move-Out (sets status to notice_period)
async function requestMoveOut(tenancyId, moveOutDate) {
  const { data, error } = await sb
    .from('tenancies')
    .update({ status: 'notice_period', move_out_date: moveOutDate })
    .eq('id', tenancyId)
    .select()
    .single();
  if (error) throw error;
  return data;
}

// 6. OWNER: Approve Move-Out & Issue Digital NOC / Clearance PDF
async function issueDigitalNOC({ tenancy, ownerName, tenantName, depositStatus }) {
  const certCode = `NWB-NOC-${Date.now().toString(36).toUpperCase()}`;
  const moveOutDate = tenancy.move_out_date || new Date().toISOString().split('T')[0];

  // Mark tenancy completed
  await sb.from('tenancies')
    .update({ status: 'completed', move_out_date: moveOutDate })
    .eq('id', tenancy.id);

  // Save NOC record to Supabase
  const { data: noc, error } = await sb.from('noc_certificates').insert([{
    tenancy_id: tenancy.id,
    certificate_code: certCode,
    owner_name: ownerName,
    tenant_name: tenantName,
    tenant_phone: tenancy.tenant_phone,
    property_name: tenancy.property_name,
    room_number: tenancy.room_number,
    move_in_date: tenancy.move_in_date,
    move_out_date: moveOutDate,
    dues_cleared: true,
    deposit_status: depositStatus || 'Refunded / Settled'
  }]).select().single();

  if (error) throw error;

  // Generate & Download PDF immediately
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF();
  doc.setFontSize(20);
  doc.text('NiwasBook - Digital NOC & Clearance Certificate', 20, 25);
  doc.setFontSize(11);
  doc.text(`Certificate ID: ${certCode}`, 20, 38);
  doc.text(`Date Issued: ${new Date().toLocaleDateString('en-IN')}`, 20, 46);
  doc.line(20, 52, 190, 52);

  doc.setFontSize(12);
  doc.text(`This certifies that ${tenantName} (${tenancy.tenant_phone})`, 20, 68);
  doc.text(`has completed their tenure at ${tenancy.property_name}, Room ${tenancy.room_number}.`, 20, 76);
  doc.text(`Tenure: ${tenancy.move_in_date} to ${moveOutDate}`, 20, 90);
  doc.text(`Rent & Dues Status: ALL CLEARED`, 20, 100);
  doc.text(`Security Deposit Status: ${depositStatus || 'Refunded / Settled'}`, 20, 110);
  doc.text(`Approved By (Owner): ${ownerName}`, 20, 128);

  doc.save(`${certCode}.pdf`);
  return noc;
}

// Expose globally so your existing app buttons can call them
window.NiwasSync = {
  sendTenantInvite,
  getPendingInvites,
  respondToInvite,
  watchTenantInvites,
  requestMoveOut,
  issueDigitalNOC
};
NiwasSync.getPendingInvites('9999999999')
  .then(() => alert('✅ Supabase connected successfully!'))
  .catch(err => alert('❌ Supabase error: ' + err.message));
