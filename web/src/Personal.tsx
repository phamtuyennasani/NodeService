import { useEffect, useRef, useState } from 'react';
import type { Dayjs } from 'dayjs';
import { Alert, App, Button, Descriptions, Drawer, Form, Grid, Input, Modal, Popconfirm, Radio, Select, Skeleton, Space, Table } from 'antd';
import { CalendarOutlined, EditOutlined, KeyOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { ApiError, mutate, request, useCatalog, useResource, withQuery } from './api';
import { creditHoldAt } from '../../src/credit-quote.js';
import { browserBodyHash } from './browser-proof';
import { CursorPagination, datetime, displayVietnamTime, EmptyState, go, number, PageHeading, Panel, ResourceError, Status, submitVietnamTime, writingStageLabel } from './shared';
import { sanitizeArticleHtml } from './article-html';
import type { Collection, PersonalJob, PersonalPlan } from './types';
import { DateTimeField } from './DateTimeField';
import { OwnKeyFields, WritingFields } from './WritingFields';
import './records.css';
import './personal.css';

type KeyValues = { base_url: string; keyAI: string; model: string };
const modelRules = [{ required: true, pattern: /^[^\s\x00-\x1f\x7f]+$/, max: 160, message: 'Nhập đúng mã model AI, không có khoảng trắng.' }];

function Connection({ plan, reload }: { plan: PersonalPlan; reload: () => void }) {
  const [form] = Form.useForm<KeyValues>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const { message } = App.useApp();
  const saved = plan.connection;
  async function update(values?: KeyValues) {
    setSaving(true);
    setError('');
    try {
      await mutate('/personal/connection', values ? 'PUT' : 'DELETE', values ?
        { base_url: values.base_url, api_key: values.keyAI, model: values.model } : undefined);
      form.resetFields();
      reload();
      message.success(values ? 'Đã lưu API key cá nhân.' : 'Đã xóa API key cá nhân.');
    } catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  }
  return <>
    <PageHeading title="API key riêng" description="Lưu kết nối OpenAI Compatible để dùng cho các website của bạn." />
    <Panel className="personal-connection" title={saved ? 'Thay kết nối' : 'Thiết lập kết nối'}>
      {saved && <Alert showIcon type="success" title={`Đang dùng ${saved.model}`} description={saved.base_url} />}
      <Form layout="vertical" form={form} onFinish={update} initialValues={{ base_url: saved?.base_url, model: saved?.model }}>
        <OwnKeyFields label={saved ? 'API key mới' : 'API key riêng'} />
        <Form.Item name="model" label="Model mặc định" rules={modelRules}><Input maxLength={160} placeholder="Ví dụ: gpt-4.1" /></Form.Item>
        <p className="muted">CRM mã hóa key và không hiển thị lại. Khi thay hoặc xóa key, lịch đã tạo vẫn dùng kết nối cũ và widget cần được cấp quyền lại.</p>
        {saved && <p className="muted">Để viết trên website, vào <a href="#websites">Website</a>, chọn tên miền rồi mở <strong>Widget viết bài</strong> để cấp quyền dùng key.</p>}
        {error && <Alert type="error" showIcon title={error} />}
        <Space wrap>
          <Button type="primary" htmlType="submit" loading={saving}>{saved ? 'Cập nhật kết nối' : 'Lưu API key'}</Button>
          {saved && <Popconfirm title="Xóa API key đã lưu?" onConfirm={() => update()} okText="Xóa" cancelText="Giữ lại">
            <Button danger disabled={saving}>Xóa key</Button>
          </Popconfirm>}
          <Button type="link" onClick={() => go('jobs')}>Về bài viết</Button>
        </Space>
      </Form>
    </Panel>
  </>;
}

function creditProblem(plan: PersonalPlan, hold?: number) {
  const credits = plan.quota_mode === 'credits';
  if (!plan.active) return 'Thời điểm này nằm ngoài thời hạn gói.';
  if (!plan.month?.remaining) return credits ? 'Đã hết Credit tháng này.' : 'Đã hết tín dụng tháng này.';
  if (!plan.day?.remaining) return credits ? 'Đã hết Credit trong ngày này.' : 'Đã hết lượt viết trong ngày này.';
  if (plan.max_length != null && plan.max_length < 600) return 'Gói chưa cho phép viết tối thiểu 600 từ. Hãy liên hệ quản trị viên.';
  if (!plan.models.length) return credits ? 'Chưa có model khả dụng có bảng giá. Hãy liên hệ quản trị viên.' : 'Chưa có model dịch vụ khả dụng. Hãy liên hệ quản trị viên.';
  if (credits && hold && hold > Math.min(plan.month.remaining, plan.day.remaining)) {
    return `Không đủ Credit để tạm giữ ${number.format(hold)} Credit. Hãy chọn model khác.`;
  }
}

function jobSource(job: PersonalJob) {
  if (job.key_mode === 'own') return 'API key riêng';
  if (job.quota_mode !== 'credits') return 'Tín dụng';
  if (job.credit_status === 'released') return 'Đã hoàn Credit';
  const amount = `${number.format(job.credit_amount ?? 0)} Credit`;
  if (job.credit_status === 'pending') return `${amount} chờ đối soát`;
  return job.credit_status === 'reserved' ? `Tạm giữ ${amount}` : amount;
}

type Funding = 'service' | 'saved' | 'once';
type Draft = KeyValues & {
  website_id: string; scheduled_at?: Dayjs; keyword: string; tone: string; style: string;
  length: number; instructions?: string; use_research: boolean;
};

function Compose({ plan, schedule, website, close, created }: {
  plan: PersonalPlan; schedule: boolean; website?: string; close: () => void; created: () => void;
}) {
  const [form] = Form.useForm<Draft>();
  const retry = useRef<{ hash: string; id: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const { message } = App.useApp();
  const saved = plan.connection;
  const credit = plan.key_mode === 'service';
  const [funding, setFunding] = useState<Funding>(credit ? 'service' : saved ? 'saved' : 'once');
  const selectedId = Form.useWatch('website_id', form);
  const sites = useCatalog('/websites', selectedId);
  const selected = sites.selected;
  const missingWebhook = schedule && selected && (!selected.webhook_url || !selected.webhook_secret_configured);
  const date = Form.useWatch('scheduled_at', form);
  const at = date?.isValid() ? submitVietnamTime(date) : undefined;
  const later = useResource<PersonalPlan>(funding === 'service' ? withQuery('/personal/plan', { at }) : null);
  const current = later.data ?? plan;
  const credits = current.quota_mode === 'credits';
  const model = Form.useWatch('model', form);
  const words = Form.useWatch('length', form);
  const hold = creditHoldAt(current.models.find(item => item.model === model), words);
  const problem = funding === 'service' ? creditProblem(current, hold) : undefined;
  const choices = [
    ...(credit ? [{ value: 'service', label: credits ? 'Credit' : 'Tín dụng' }] : []),
    ...(saved ? [{ value: 'saved', label: 'Key đã lưu' }] : []),
    { value: 'once', label: 'Nhập key riêng' },
  ];
  function defaultModel(source: Funding) {
    if (source !== 'service') return source === 'saved' ? saved?.model : undefined;
    const available = Math.min(current.day?.remaining ?? 0, current.month?.remaining ?? 0);
    return (current.models.find(item => (creditHoldAt(item, words) ?? 0) <= available) ?? current.models[0])?.model;
  }
  async function submit(values: Draft) {
    if (saving || missingWebhook || problem || later.loading || later.error) return;
    setSaving(true);
    setError('');
    try {
      const { scheduled_at, base_url, keyAI, ...fields } = values;
      const body = JSON.stringify({
        ...fields, key_mode: funding === 'service' ? 'service' : 'own',
        ...(funding === 'service' ? { expected_quota: credits
          ? { mode: 'credits', credit_value_vnd: current.credit_value_vnd, credit_hold: creditHoldAt(current.models.find(item => item.model === values.model), values.length) }
          : { mode: 'articles' } } : {}),
        ...(schedule && scheduled_at ? { scheduled_at: submitVietnamTime(scheduled_at), publish: true } : {}),
        ...(funding === 'saved' ? { saved_connection: saved!.id } : {}),
        ...(funding === 'once' ? { base_url, keyAI } : {}),
      });
      // Reuse the request ID after a lost response without retaining a copy of the API key.
      const hash = await browserBodyHash(body);
      if (retry.current?.hash !== hash) retry.current = { hash, id: crypto.randomUUID() };
      await request(schedule ? '/schedules' : '/jobs', {
        method: 'POST', body, headers: { 'Idempotency-Key': retry.current.id },
      });
      message.success(schedule ? 'Đã tạo lịch đăng bài.' : 'Đã đưa bài viết vào hàng đợi.');
      created();
    } catch (e) {
      setSaving(false);
      if (e instanceof ApiError && e.status < 500) {
        setError(e.message);
        later.reload();
      } else {
        // Do not block a retry if the original request reserved the last credit.
        setError('Chưa nhận được xác nhận. Giữ nguyên nội dung và bấm lại để kiểm tra yêu cầu, tránh tạo bài trùng.');
      }
    }
  }
  return <Modal className="schedule-modal personal-compose" open width={620} title={schedule ? 'Lên lịch đăng bài' : 'Viết bài ngay'}
    onCancel={() => !saving && close()} onOk={() => form.submit()} okText={schedule ? 'Tạo lịch đăng' : 'Viết bài ngay'}
    cancelText="Hủy" confirmLoading={saving} okButtonProps={{ disabled: Boolean(missingWebhook || problem || later.loading || later.error) }}>
    <Form form={form} layout="vertical" onFinish={submit} onValuesChange={() => setError('')} initialValues={{
      website_id: website, model: defaultModel(funding), length: Math.max(600, Math.min(1200, credit ? plan.max_length ?? 1200 : 1200)),
      tone: 'Chuyên nghiệp', style: 'SEO', use_research: true,
    }}>
      <ResourceError error={sites.error} onRetry={sites.reload} />
      <div className={schedule ? 'form-grid' : undefined}>
        <Form.Item name="website_id" label="Website" rules={[{ required: true, message: 'Chọn website.' }]}>
          <Select showSearch={sites.searchConfig} loading={sites.loading} options={sites.options} placeholder="Chọn website" />
        </Form.Item>
        {schedule && <Form.Item name="scheduled_at" label="Giờ đăng (giờ Việt Nam)" rules={[
          { required: true, message: 'Chọn thời gian đăng.' },
          { validator: (_, value?: Dayjs) => !value || (value.isValid() && Date.parse(submitVietnamTime(value)) > Date.now())
            ? Promise.resolve() : Promise.reject(new Error('Chọn thời điểm trong tương lai.')) },
        ]}><DateTimeField seconds /></Form.Item>}
      </div>
      {missingWebhook ? <Alert type="warning" showIcon title="Website cần URL và khóa webhook để nhận bài."
        action={<Button onClick={() => go('websites', { website: selected.id })}>Cấu hình</Button>} /> :
        <p className="muted personal-hint">{schedule
          ? 'AI bắt đầu viết trước giờ đăng tối đa 15 phút. CRM gửi yêu cầu đăng qua webhook khi đến giờ hoặc ngay khi viết xong nếu trễ. Website cần hỗ trợ xuất bản.'
          : 'Bạn có thể xem và sao chép bài sau khi viết xong. Bài viết ngay sẽ không tự gửi lên website.'}</p>}
      <Form.Item label="Nguồn viết bài">
        <Radio.Group value={funding} options={choices} onChange={event => {
          setFunding(event.target.value);
          form.setFields([{ name: 'length', errors: [] }]);
          form.setFieldsValue({ model: defaultModel(event.target.value), keyAI: undefined, base_url: undefined });
          setError('');
        }} />
      </Form.Item>
      {funding === 'service' && <>
        <ResourceError error={later.error} onRetry={later.reload} />
        {later.loading ? <p role="status">Đang kiểm tra hạn mức…</p> : problem ?
          <Alert type="warning" title={problem} description="Bạn có thể dùng API key riêng." showIcon /> :
          <p className="personal-hint">{displayVietnamTime(current.at).format('MM/YYYY')} · Còn {number.format(current.month?.remaining ?? 0)} {credits ? 'Credit' : 'bài'} trong tháng, {number.format(current.day?.remaining ?? 0)} {credits ? 'Credit' : 'lượt'} trong ngày.
            {credits && hold != null && <><br /><strong>Tạm giữ {number.format(hold)} Credit.</strong> 1 Credit = {number.format(current.credit_value_vnd ?? 1)}đ. Chỉ trừ chi phí AI phát sinh, kể cả lượt thử lại hoặc bài lỗi có tính phí. Phần dư được hoàn lại.</>}
            {current.max_length && ` Tối đa ${current.max_length} từ/bài.`}</p>}
      </>}
      {funding === 'saved' && <p className="muted personal-hint">{saved?.base_url} · Không trừ {credits ? 'Credit' : 'tín dụng'}.</p>}
      {funding === 'once' && <><p className="muted personal-hint">Kết nối OpenAI Compatible cho riêng bài này. Không trừ {credits ? 'Credit' : 'tín dụng'}.</p><OwnKeyFields /></>}
      <Form.Item name="model" label="Model AI" rules={modelRules}>
        {funding === 'service' ? <Select options={current.models.map(item => ({ value: item.model, label: `${item.display_name} · ${item.provider}${item.credit_hold ? ` · Giữ ${number.format(creditHoldAt(item, words)!)} Credit` : ""}` }))} />
          : <Input maxLength={160} placeholder="Mã model của nhà cung cấp" />}
      </Form.Item>
      <WritingFields maxWords={funding === 'service' ? current.max_length : undefined} />
      {error && <Alert type="error" showIcon title={error} />}
    </Form>
  </Modal>;
}

function JobState({ job }: { job: PersonalJob }) {
  if (job.delivery_status === 'canceled') return <span className="status-tag">Đã hủy đăng</span>;
  if (job.status === 'writing') return <span className="status-tag" data-tone="active">{writingStageLabel(job.writing_stage)}</span>;
  if (job.delivery_status === 'failed') return <span className="status-tag" data-tone="error">Lỗi giao bài</span>;
  if (job.delivery_status === 'pending') return <span className="status-tag" data-tone="waiting">Chờ giao</span>;
  return <Status value={job.delivery_status ?? job.status} />;
}

function Details({ job, cancel }: { job: PersonalJob; cancel: () => Promise<void> }) {
  const { message } = App.useApp();
  const article = job.article;
  const keep = ['writing', 'ready'].includes(job.status);
  return <>
    <Descriptions column={1} size="small" items={[
      { key: 'keyword', label: 'Từ khóa', children: job.keyword },
      { key: 'site', label: 'Website', children: job.website_name },
      { key: 'time', label: job.publish_at ? 'Giờ đăng' : job.scheduled_at ? 'Giờ viết' : 'Ngày tạo', children: datetime(job.scheduled_at ?? job.created_at) },
      { key: 'source', label: 'Nguồn viết', children: `${jobSource(job)} · ${job.model}` },
      { key: 'state', label: 'Trạng thái', children: <JobState job={job} /> },
      ...(job.id_post ? [{ key: 'post', label: 'ID bài trên website', children: job.id_post }] : []),
    ]} />
    {job.can_cancel && <Popconfirm title={keep ? 'Hủy gửi bài lên website?' : 'Hủy lịch viết và đăng bài?'}
      description={keep ? (job.quota_mode === 'credits' ? 'Bài vẫn được lưu trong CRM và tính Credit khi viết thành công.' : 'Bài vẫn được lưu trong CRM và tính lượt nếu dùng tín dụng.') : job.quota_mode === 'credits' ? 'Credit đang tạm giữ sẽ được hoàn lại.' : job.key_mode === 'service' ? 'Lượt tín dụng đang giữ sẽ được trả lại.' : 'Yêu cầu viết bài sẽ được hủy.'}
      onConfirm={cancel} okText="Hủy lịch" cancelText="Giữ lịch">
      <Button danger>Hủy lịch</Button>
    </Popconfirm>}
    {job.error_message && <Alert type="error" showIcon title={job.error_message} />}
    {job.delivery_status === 'failed' && <Alert type="error" showIcon title="Website chưa xác nhận đã lưu bài." description="Kiểm tra cấu hình webhook và liên hệ quản trị viên để gửi lại." />}
    {job.delivery_status === 'delivered' && <p className="muted">Website đã xác nhận lưu bài. Kiểm tra trạng thái xuất bản trên website.</p>}
    {article && <>
      <Button onClick={async () => {
        try { await navigator.clipboard.writeText(article.Content); message.success('Đã sao chép nội dung HTML.'); }
        catch { message.error('Trình duyệt không cho phép sao chép tự động.'); }
      }}>Sao chép HTML</Button>
      <article className="article-preview">
        <h2>{article.Title}</h2>
        <div dangerouslySetInnerHTML={{ __html: sanitizeArticleHtml(article.Content) }} />
        {article.SeoTitle && <p><strong>Tiêu đề SEO</strong> · {article.SeoTitle}</p>}
        {article.Description && <p>{article.Description}</p>}
        {article.Keywords && <p>{article.Keywords.join(', ')}</p>}
      </article>
    </>}
  </>;
}

function Articles({ plan, query, reload }: { plan: PersonalPlan; query: URLSearchParams; reload: () => void }) {
  const screens = Grid.useBreakpoint();
  const { message } = App.useApp();
  // Keep the selected connection revision stable while the credit balance refreshes.
  const [compose, setCompose] = useState<{ schedule: boolean; plan: PersonalPlan }>();
  const [website, setWebsite] = useState(query.get('website_id') ?? undefined);
  const [selected, setSelected] = useState<string>();
  const [cursor, setCursor] = useState<string[]>([]);
  const sites = useCatalog('/websites', website);
  const jobs = useResource<Collection<PersonalJob>>(withQuery('/personal/jobs', { website_id: website, cursor: cursor.at(-1) }), { keepDataOnError: true });
  const detail = useResource<PersonalJob>(selected ? `/personal/jobs/${selected}` : null);
  const rows = jobs.data?.data ?? [];
  const active = rows.some(row => ['queued', 'scheduled', 'writing'].includes(row.status) || ['sending', 'pending'].includes(row.delivery_status ?? ''));
  function refresh() { jobs.reload(); detail.reload(); reload(); }
  useEffect(() => {
    // Widget activity can change usage even when no CRM job is in progress.
    const sync = () => {
      if (!document.hidden) { jobs.revalidate(); detail.revalidate(); reload(); }
    };
    const id = active ? window.setInterval(sync, 10000) : undefined;
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [active, selected, website]);
  const empty = !sites.loading && !sites.error && !sites.options.length && !website;
  const month = plan.month;
  const credits = plan.quota_mode === 'credits';
  const connection = plan.connection;
  return <>
    <PageHeading title="Bài viết & lịch đăng" description="Theo dõi bài viết và lịch giao tới từng website theo giờ Việt Nam." action={<Space wrap>
      <Button icon={<EditOutlined />} disabled={empty} onClick={() => setCompose({ schedule: false, plan })}>Viết bài ngay</Button>
      <Button type="primary" icon={<CalendarOutlined />} disabled={empty} onClick={() => setCompose({ schedule: true, plan })}>Lên lịch đăng</Button>
    </Space>} />
    <section className="personal-balance" aria-label="Nguồn viết bài">
      {month ? <div>
        <span>{credits ? 'Credit' : 'Tín dụng'} tháng {displayVietnamTime(plan.at).format('MM/YYYY')}</span>
        <strong>{number.format(month.remaining)} / {number.format(month.limit)} {credits ? 'Credit' : 'bài'} còn lại</strong>
        <small>{number.format(month.used)} đã dùng · {number.format(month.reserved)} đang giữ · Cấp lại {displayVietnamTime(month.resets_at).format('DD/MM')}</small>
      </div> : <div><span>Gói viết bài</span><strong>API key riêng</strong><small>Bạn chưa được cấp hạn mức tháng.</small></div>}
      <div>
        <span>Kết nối AI cá nhân</span>
        <strong>{connection?.model ?? 'Chưa lưu API key'}</strong>
        <a href="#connection"><KeyOutlined /> {connection ? 'Quản lý API key' : 'Thiết lập API key'}</a>
      </div>
    </section>
    <ResourceError error={sites.error} onRetry={sites.reload} />
    <ResourceError error={jobs.error} onRetry={jobs.reload} />
    {empty ? <Panel className="personal-start" title="Thêm website đầu tiên">
      <p>Nhập tên miền để bắt đầu viết. Để lên lịch đăng, bạn cần thêm URL nhận bài và cài khóa webhook trên website.</p>
      <Button type="primary" icon={<PlusOutlined />} onClick={() => go('websites', { add: '1' })}>Thêm website</Button>
    </Panel> : <Panel className="table-panel record-panel">
      <div className="table-toolbar">
        <Select allowClear showSearch={sites.searchConfig} loading={sites.loading} value={website} aria-label="Lọc theo website"
          placeholder="Tất cả website" options={sites.options} onChange={id => { setWebsite(id); setCursor([]); }} />
        <Button icon={<ReloadOutlined />} onClick={refresh} loading={jobs.loading}>Làm mới</Button>
      </div>
      <Table rowKey="id" dataSource={rows} pagination={false} loading={jobs.loading && !jobs.data}
        locale={{ emptyText: <EmptyState description="Chưa có yêu cầu viết bài" /> }} columns={[
          { title: 'Bài viết', key: 'keyword', render: (_, row) =>
            <button className="table-link table-identity" onClick={() => setSelected(row.id)}>
              <strong>{row.keyword}</strong><small>{row.website_name}</small>
              {!screens.md && <small>{datetime(row.scheduled_at ?? row.created_at)} · {jobSource(row)}</small>}
            </button> },
          { title: 'Nguồn viết', key: 'source', responsive: ['md'], render: (_, row) => jobSource(row) },
          { title: 'Thời gian', key: 'time', responsive: ['md'], render: (_, row) =>
            <div className="table-identity">{datetime(row.scheduled_at ?? row.created_at)}<small>{row.publish_at ? 'Hẹn đăng' : row.scheduled_at ? 'Hẹn viết' : 'Viết ngay'}</small></div> },
          { title: 'Trạng thái', key: 'status', width: screens.md ? 165 : 120, render: (_, row) => <JobState job={row} /> },
        ]} />
      <CursorPagination cursor={cursor} setCursor={setCursor} next={jobs.data?.next_cursor} />
    </Panel>}
    {compose && <Compose schedule={compose.schedule} plan={compose.plan} website={website} close={() => setCompose(undefined)}
      created={() => { setCompose(undefined); setCursor([]); setWebsite(undefined); refresh(); }} />}
    <Drawer open={Boolean(selected)} title="Chi tiết bài viết" size={690} onClose={() => setSelected(undefined)}>
      <ResourceError error={detail.error} onRetry={detail.reload} />
      {detail.loading && !detail.data && <Skeleton active />}
      {detail.data && <div className="personal-detail"><Details job={detail.data} cancel={async () => {
        try { await mutate(`/personal/schedules/${selected}`, 'DELETE'); message.success('Đã hủy lịch.'); setSelected(undefined); }
        catch (e) { message.error((e as Error).message); }
        refresh();
      }} /></div>}
    </Drawer>
  </>;
}

export function Personal({ query, connection }: { query: URLSearchParams; connection: boolean }) {
  const plan = useResource<PersonalPlan>('/personal/plan', { keepDataOnError: !connection });
  return <>
    <ResourceError error={plan.error} onRetry={plan.reload} />
    {!plan.data ? !plan.error && <Skeleton active /> : connection ?
      <Connection key={plan.data.connection?.id ?? 'new'} plan={plan.data} reload={plan.reload} /> :
      <Articles plan={plan.data} query={query} reload={plan.revalidate} />}
  </>;
}
