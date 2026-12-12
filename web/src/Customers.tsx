import { useState } from 'react';
import {
  App, Button, Checkbox, Descriptions, Drawer, Form, Grid, Input, InputNumber, Modal, Progress, Select, Space, Table, Tabs, Tag,
} from 'antd';
import { ArrowRightOutlined, DeleteOutlined, EditOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import type dayjs from 'dayjs';
import { mutate, useResource, useSearchValue, withQuery } from './api';
import { CursorPagination, datetime, displayVietnamTime, EmptyState, go, number, PageHeading, Panel, ResourceError, submitVietnamTime } from './shared';
import type { CatalogProvider, Collection, Customer, Usage, UsagePeriod, Website } from './types';
import { DateTimeField } from './DateTimeField';
import './records.css';

function initials(name: string) {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [name];
  return words.slice(0, 2).map(word => word.charAt(0)).join('').toLocaleUpperCase('vi');
}

function Quota({ title, period, credits }: { title: string; period: UsagePeriod | null; credits: boolean }) {
  if (!period) return null;
  const used = period.limit ? Math.min(100, 100 * period.used / period.limit) : 0;
  const held = period.limit ? Math.min(100, 100 * (period.used + period.reserved) / period.limit) : 0;
  return <div className="quota">
    <div className="quota-header"><strong>{title}</strong><span>{number.format(period.remaining)} {credits ? 'Credit' : 'lượt'} còn lại</span></div>
    <Progress percent={held} success={{ percent: used, strokeColor: '#42644c' }} strokeColor="#e4b653" showInfo={false} aria-label={title} />
    <div className="quota-detail"><span>{number.format(period.used)} đã dùng</span><span>{number.format(period.reserved)} đang giữ</span><span>{number.format(period.limit)} {credits ? 'Credit' : 'tổng lượt'}</span></div>
    <div className="muted quota-reset">Kỳ mới {datetime(period.resets_at)}</div>
  </div>;
}

function Profile({ customer }: { customer: Customer }) {
  const credits = customer.quota_mode === 'credits';
  const { message } = App.useApp();
  const [pending, setPending] = useState<NonNullable<Usage['reservations']>[number]>();
  const [settling, setSettling] = useState(false);
  const [settlement] = Form.useForm<{ actual_vnd: number }>();
  const usage = useResource<Usage>(`/customers/${customer.id}/usage`);
  const websites = useResource<Collection<Website>>(withQuery('/websites', { customer_id: customer.id }));
  const models = useResource<Collection<CatalogProvider>>(customer.key_mode === 'service' && !credits ? '/providers' : null);
  const names = new Map((models.data?.data ?? []).flatMap(provider => provider.models.map(model => [model.model,
    `${model.display_name} · ${provider.display_name}`] as const)));
  return <>
    <Descriptions className="profile-description" column={1} size="small" items={[
      { key: 'login', label: 'Đăng nhập CRM', children: customer.login
        ? `${customer.login.username} · ${customer.login.enabled ? 'Đang hoạt động' : 'Đã khóa'}` : 'Chưa cấp tài khoản' },
      { key: 'mode', label: 'Gói viết', children: credits ? 'Credit theo chi phí AI' : customer.key_mode === 'service' ? (customer.login ? 'Tín dụng hoặc API key riêng' : 'Key dịch vụ') : 'Key riêng' },
      { key: 'email', label: 'Email', children: customer.email || '—' },
      { key: 'phone', label: 'Điện thoại', children: customer.phone || '—' },
      { key: 'notes', label: 'Ghi chú', children: customer.notes || '—' },
    ]} />
    {customer.key_mode === 'service' && <>
      <ResourceError error={usage.error} onRetry={usage.reload} />
      {usage.loading && <div className="muted">Đang tải hạn mức…</div>}
      {usage.data && <div className="quota-grid"><Quota credits={credits} title="Hôm nay" period={usage.data.day} /><Quota credits={credits} title="Tháng này" period={usage.data.month} /></div>}
      <Descriptions className="profile-description" column={1} size="small" items={[
        ...(credits ? [{ key: 'value', label: 'Quy đổi', children: `1 Credit = ${number.format(customer.credit_value_vnd ?? 1)}đ chi phí AI` }] : []),
        { key: 'models', label: 'Model được phép', children: credits ? 'Tất cả model đang bật có key dịch vụ và bảng giá' : customer.allowed_models?.map(model => names.get(model) ?? model).join(', ') || '—' },
        { key: 'words', label: 'Độ dài tối đa', children: customer.max_length ? `${number.format(customer.max_length)} từ` : '—' },
        { key: 'period', label: 'Hiệu lực', children: `${datetime(customer.active_from)} → ${datetime(customer.active_until)}` },
      ]} />
    </>}
    <Tabs onChange={key => { if (key === 'quota') usage.revalidate(); }} items={[
      { key: 'websites', label: `Website (${customer.website_count})`, children: <>
        <ResourceError error={websites.error} onRetry={websites.reload} />
        <Table size="small" rowKey="id" loading={websites.loading} dataSource={websites.data?.data ?? []} pagination={false} columns={[
          { title: 'Website', dataIndex: 'name' },
          { title: 'Tên miền', dataIndex: 'domain' },
        ]} locale={{ emptyText: <EmptyState description="Khách hàng chưa có website" /> }} />
        <Button type="link" onClick={() => go('websites', { customer_id: customer.id })}>Quản lý website <ArrowRightOutlined /></Button>
      </> },
      { key: 'jobs', label: 'Bài viết', children: <Button onClick={() => go('jobs', { customer_id: customer.id, status: 'ready' })}>Xem {number.format(customer.article_count)} bài đã viết <ArrowRightOutlined /></Button> },
      ...(customer.key_mode === 'service' || usage.data?.reservations?.length ? [{ key: 'quota', label: 'Lịch sử hạn mức', children: <>
        <ResourceError error={usage.error} onRetry={usage.reload} />
        <Table size="small" rowKey="job_id" loading={usage.loading} dataSource={usage.data?.reservations ?? []} scroll={{ x: 610 }} pagination={{ pageSize: 8, hideOnSinglePage: true }} columns={[
          { title: 'Yêu cầu', key: 'job', render: (_, row) => <button className="table-link" onClick={() => go('jobs', { job: row.job_id })}><strong>{row.keyword}</strong></button> },
          { title: 'Website', dataIndex: 'website_name' },
          { title: 'Ngày tính', dataIndex: 'quota_day' },
          { title: 'Hạn mức', key: 'amount', render: (_, row) => <>
            {number.format(row.amount ?? 1)} {row.quota_mode === 'credits' ? 'Credit' : 'bài'}
            {row.actual_vnd != null && <div className="muted">{number.format(Number(row.actual_vnd))}đ chi phí AI</div>}
            {row.pending_reason === 'over_budget' && <div className="muted">Vượt khoản giữ · AI báo {number.format(Number(row.reported_vnd))}đ</div>}
            {!!row.waived_credits && <div className="muted">Miễn {number.format(row.waived_credits)} Credit vượt hạn mức</div>}
          </> },
          { title: 'Trạng thái', dataIndex: 'status', render: (value, row) => row.pending_cost
            ? <Button size="small" onClick={() => { setPending(row); }}>Chờ đối soát</Button>
            : <Tag color={value === 'used' ? 'success' : 'blue'}>{value === 'used' ? 'Đã dùng' : 'Đang giữ'}</Tag> },
        ]} locale={{ emptyText: <EmptyState description="Chưa có lượt trong tháng" /> }} />
      </> }] : []),
      { key: 'cost', label: 'Chi phí', children: <Button onClick={() => go('overview', { customer_id: customer.id })}>Xem chi phí AI của khách hàng <ArrowRightOutlined /></Button> },
    ]} />
    <Modal title="Đối soát Credit" open={Boolean(pending)} onCancel={() => !settling && setPending(undefined)}
      okText="Chốt chi phí" cancelText="Hủy" confirmLoading={settling} onOk={() => settlement.submit()} destroyOnHidden>
      <p><strong>{pending?.keyword}</strong></p>
      <p>{pending?.pending_reason === 'over_budget'
        ? `AI báo ${number.format(Number(pending.reported_vnd))}đ, vượt khoản đã giữ.`
        : 'Nhà cung cấp chưa trả đủ dữ liệu.'} Đã giữ {number.format(pending?.amount ?? 0)} Credit. Chỉ chốt tổng phí đã xác minh. Nếu vượt khoản giữ, cần thỏa thuận phần chênh lệch với khách trước khi chốt.</p>
      <Form form={settlement} preserve={false} layout="vertical" onFinish={async values => {
        if (!pending || settling) return;
        setSettling(true);
        try {
          await mutate(`/customers/${customer.id}/credits/${pending.job_id}/settle`, 'POST', values);
          message.success('Đã chốt chi phí AI.');
          setPending(undefined);
          usage.reload();
        } catch (error) { message.error((error as Error).message); }
        finally { setSettling(false); }
      }}>
        <Form.Item name="actual_vnd" label="Tổng chi phí AI (đồng)" extra={`1 Credit = ${number.format(pending?.credit_value_vnd ?? 1)}đ khi nhận bài.`}
          rules={[{ required: true, type: 'number', min: 0, max: 999999999, message: 'Nhập tổng chi phí đã xác minh.' }]}>
          <InputNumber min={0} max={999999999} precision={2} />
        </Form.Item>
      </Form>
    </Modal>
  </>;
}

type CustomerDraft = Omit<Customer, 'key_mode' | 'id' | 'website_count' | 'article_count' | 'active_from' | 'active_until'> & {
  package_type: 'own' | 'service' | 'credits';
  personal?: boolean;
  login_enabled?: boolean;
  login_username?: string;
  login_password?: string;
  active_from?: dayjs.Dayjs | null;
  active_until?: dayjs.Dayjs | null;
};

export function Customers({ query }: { query: URLSearchParams }) {
  const screens = Grid.useBreakpoint();
  const [search, setSearch] = useState('');
  const [cursor, setCursor] = useState<string[]>([]);
  const q = useSearchValue(search);
  const [selectedId, setSelectedId] = useState(query.get('customer'));
  const [editing, setEditing] = useState<Customer | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<CustomerDraft>();
  const hasLogin = Boolean(editing && editing !== 'new' && editing.login);
  const personal = Form.useWatch('personal', form) || hasLogin;
  const mode = Form.useWatch('package_type', form);
  const credits = mode === 'credits';
  const maxLimit = credits ? 1_000_000_000 : 1_000_000;
  const selectedModels = Form.useWatch('allowed_models', form) ?? [];
  const catalog = useResource<{ data: CatalogProvider[] }>(editing && mode === 'service' ? '/providers' : null);
  const modelGroups = (catalog.data?.data ?? []).map(provider => ({
    label: provider.display_name,
    options: provider.models.filter(item => provider.enabled && item.enabled).map(item => ({
      value: item.model, label: `${item.display_name === (item.upstream_model ?? item.model) ? item.display_name : `${item.display_name} (${item.upstream_model ?? item.model})`} · ${provider.display_name}`,
    })),
  })).filter(group => group.options.length);
  const available = new Set(modelGroups.flatMap(group => group.options.map(option => option.value)));
  const previousModels = editing && editing !== 'new' ? editing.allowed_models ?? [] : [];
  if (catalog.data) {
    const inactive = previousModels.filter(model => selectedModels.includes(model) && !available.has(model));
    const inactiveNames = new Map(catalog.data.data.flatMap(provider => provider.models.map(model => [model.model, `${model.display_name} · ${provider.display_name}`] as const)));
    if (inactive.length) modelGroups.push({ label: 'Đã ngừng cung cấp', options: inactive.map(model => ({ value: model, label: inactiveNames.get(model) ?? model })) });
  }
  const { message, modal } = App.useApp();
  const customers = useResource<Collection<Customer>>(withQuery('/customers', { q, cursor: cursor.at(-1), limit: 12 }));
  const details = useResource<Collection<Customer>>(selectedId ? withQuery('/customers', { id: selectedId, limit: 1 }) : null);
  const selected = details.data?.data[0] ?? customers.data?.data.find((item) => item.id === selectedId);
  const rows = customers.data?.data ?? [];

  function open(customer: Customer | 'new') {
    setEditing(customer);
    form.resetFields();
    if (customer === 'new') form.setFieldsValue({ package_type: 'own', credit_value_vnd: 1 });
    else form.setFieldsValue({
      ...customer,
      package_type: customer.quota_mode === 'credits' ? 'credits' : customer.key_mode,
      credit_value_vnd: customer.credit_value_vnd ?? 1,
      personal: Boolean(customer.login), login_enabled: customer.login?.enabled,
      login_username: customer.login?.username,
      daily_limit: (customer.login || customer.quota_mode === 'credits') && customer.daily_limit === customer.monthly_limit ? null : customer.daily_limit,
      active_from: customer.active_from ? displayVietnamTime(customer.active_from) : null,
      active_until: customer.active_until ? displayVietnamTime(customer.active_until) : null,
    });
  }

  async function save(values: CustomerDraft) {
    if (!editing) return;
    setSaving(true);
    const service = values.package_type !== 'own';
    const body = {
      name: values.name.trim(),
      ...(personal ? { login: {
        ...(hasLogin ? { enabled: values.login_enabled } : { username: values.login_username }),
        ...(values.login_password ? { password: values.login_password } : {}),
      } } : {}),
      email: values.email || null,
      phone: values.phone || null,
      notes: values.notes || null,
      key_mode: service ? 'service' : 'own',
      quota_mode: values.package_type === 'credits' ? 'credits' : 'articles',
      credit_value_vnd: values.package_type === 'credits' ? values.credit_value_vnd : null,
      daily_limit: service ? values.daily_limit ?? null : null,
      monthly_limit: service ? values.monthly_limit ?? null : null,
      allowed_models: values.package_type === 'service' ? values.allowed_models ?? [] : [],
      max_length: service ? values.max_length ?? null : null,
      active_from: service && values.active_from ? submitVietnamTime(values.active_from) : null,
      active_until: service && values.active_until ? submitVietnamTime(values.active_until) : null,
    };
    try {
      const saved = await mutate<Customer>(editing === 'new' ? '/customers' : `/customers/${editing.id}`, editing === 'new' ? 'POST' : 'PATCH', body);
      customers.reload();
      details.reload();
      form.resetFields();
      setEditing(null);
      setSelectedId(saved.id);
      message.success(editing === 'new' ? 'Đã thêm khách hàng.' : 'Đã cập nhật khách hàng.');
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function removeCustomer(customer: Customer) {
    modal.confirm({
      title: `Xóa khách hàng ${customer.name}?`,
      content: 'Khách hàng chỉ xóa được khi chưa có website hoặc yêu cầu viết. Tài khoản đăng nhập đi kèm cũng sẽ bị xóa.',
      okText: 'Xóa khách hàng', cancelText: 'Hủy', okButtonProps: { danger: true },
      async onOk() {
        try {
          await mutate(`/customers/${customer.id}`, 'DELETE');
          message.success('Đã xóa khách hàng.');
          setSelectedId(null); customers.reload(); details.reload();
        } catch (error) { message.error((error as Error).message); }
      },
    });
  }

  return <>
    <PageHeading title="Khách hàng" description="Quản lý hồ sơ, gói viết bài và hạn mức của từng khách hàng." action={<Button type="primary" icon={<PlusOutlined />} onClick={() => open('new')}>Thêm khách hàng</Button>} />
    <ResourceError error={customers.error} onRetry={customers.reload} />
    <Panel className="table-panel record-panel">
      <div className="table-toolbar"><Input prefix={<SearchOutlined />} placeholder="Tên, email hoặc số điện thoại" aria-label="Tìm khách hàng" allowClear value={search} onChange={(event) => { setSearch(event.target.value); setCursor([]); }} /></div>
      <Table rowKey="id" dataSource={rows} loading={customers.loading} scroll={screens.md ? { x: 760 } : undefined}
        locale={{ emptyText: <EmptyState description={q ? 'Không tìm thấy khách hàng' : 'Chưa có khách hàng'} /> }}
        pagination={false}
        columns={[
          { title: 'Khách hàng', key: 'name', render: (_, row) => <button className="table-link contact-name" onClick={() => setSelectedId(row.id)}>
            <span className="record-avatar" aria-hidden="true">{initials(row.name)}</span>
            <span><strong>{row.name}</strong>{row.login && <small>{row.login.username} · {row.login.enabled ? 'Cá nhân' : 'Đã khóa'}</small>}
              {(row.email || row.phone) ? <small>{row.email || row.phone}</small> : !screens.md && <small>{number.format(row.website_count)} website · {number.format(row.article_count)} bài</small>}
            </span>
          </button> },
          { title: 'Gói viết bài', dataIndex: 'key_mode', width: screens.md ? undefined : 105, render: (value, row) => <span className={'record-pill ' + (value === 'service' ? 'is-service' : '')}>{value === 'service' ? row.quota_mode === 'credits' ? `${number.format(row.monthly_limit ?? 0)} Credit/tháng` : row.login ? `${number.format(row.monthly_limit ?? 0)} bài/tháng` : 'Key dịch vụ' : 'Key riêng'}</span> },
          { title: 'Website', dataIndex: 'website_count', responsive: ['md'], align: 'right', render: (value) => number.format(value) },
          { title: 'Bài đã viết', dataIndex: 'article_count', responsive: ['md'], align: 'right', render: (value) => number.format(value) },
          { title: '', key: 'actions', width: 104, responsive: ['md'], align: 'right', render: (_, row) => <Space size={2}><Button type="text" icon={<EditOutlined />} title={'Chỉnh sửa ' + row.name} aria-label={'Chỉnh sửa ' + row.name} onClick={() => open(row)} /><Button type="text" danger icon={<DeleteOutlined />} title={'Xóa ' + row.name} aria-label={'Xóa ' + row.name} onClick={() => removeCustomer(row)} /></Space> },
        ]} />
      <CursorPagination cursor={cursor} setCursor={setCursor} next={customers.data?.next_cursor} />
    </Panel>
    <Drawer size={600} title={selected?.name ?? 'Hồ sơ khách hàng'} open={Boolean(selectedId)} onClose={() => setSelectedId(null)}
      extra={selected && <Space><Button onClick={() => open(selected)}>Chỉnh sửa</Button><Button danger icon={<DeleteOutlined />} onClick={() => removeCustomer(selected)}>Xóa khách hàng</Button></Space>}>
      <ResourceError error={details.error} onRetry={details.reload} />
      {!selected && !details.error && (details.loading ? <p className="muted">Đang tải hồ sơ…</p> : <EmptyState description="Không tìm thấy khách hàng" />)}
      {selected && <Profile key={[selected.id, selected.key_mode, selected.quota_mode, selected.monthly_limit, selected.daily_limit].join("-")} customer={selected} />}
    </Drawer>
    <Modal className="customer-edit" title={editing === 'new' ? 'Thêm khách hàng' : 'Chỉnh sửa khách hàng'} open={Boolean(editing)} onCancel={() => { form.resetFields(); setEditing(null); }} width={590}
      onOk={() => form.submit()} okText="Lưu khách hàng" confirmLoading={saving} forceRender>
      <Form form={form} layout="vertical" onFinish={save}>
        <Form.Item name="name" label="Tên khách hàng" rules={[{ required: true, whitespace: true, message: 'Nhập tên khách hàng.' }]}><Input /></Form.Item>
        <div className="form-grid">
          <Form.Item name="email" label="Email" rules={[{ required: Boolean(personal && !hasLogin), message: 'Nhập email để nhận OTP.' }, { type: 'email', message: 'Email không hợp lệ.' }]}><Input /></Form.Item>
          <Form.Item name="phone" label="Điện thoại"><Input /></Form.Item>
        </div>
        {hasLogin
          ? <Form.Item name="login_enabled" valuePropName="checked" extra="Bỏ chọn để khóa đăng nhập và thu hồi phiên CRM. Khách hàng tự đổi email nhận OTP trong Tài khoản.">
            <Checkbox>Cho phép đăng nhập CRM</Checkbox>
          </Form.Item>
          : <Form.Item name="personal" valuePropName="checked" extra={personal ? 'Xác nhận email trên thuộc về khách hàng trước khi cấp tài khoản nhận OTP.' : undefined}>
            <Checkbox>Cấp tài khoản CRM cá nhân</Checkbox>
          </Form.Item>}
        {personal && <div className="form-grid">
          <Form.Item name="login_username" label="Tên đăng nhập" preserve={false} rules={[{ required: true, pattern: /^[\w.@-]{3,100}$/, message: 'Dùng 3–100 chữ cái không dấu, số hoặc . @ _ -' }]}>
            <Input autoComplete="off" disabled={hasLogin} maxLength={100} />
          </Form.Item>
          <Form.Item name="login_password" label={hasLogin ? 'Đặt lại mật khẩu' : 'Mật khẩu ban đầu'} preserve={false}
            rules={[{ required: !hasLogin, min: 12, max: 256, message: 'Nhập mật khẩu từ 12 đến 256 ký tự.' }]}>
            <Input.Password autoComplete="new-password" placeholder={hasLogin ? 'Để trống để giữ nguyên' : 'Tối thiểu 12 ký tự'} maxLength={256} />
          </Form.Item>
        </div>}
        <Form.Item name="package_type" label="Gói viết bài" rules={[{ required: true }]}>
          <Select onChange={value => {
            if ((value === 'credits') !== credits) form.setFieldsValue({ daily_limit: null, monthly_limit: null });
          }} options={[
            { value: 'own', label: personal ? 'Chỉ dùng API key riêng' : 'Dùng key riêng' },
            { value: 'service', label: personal ? 'Cấp tín dụng tháng theo số bài' : 'Dùng key dịch vụ' },
            { value: 'credits', label: 'Cấp Credit theo chi phí AI' },
          ]} />
        </Form.Item>
        {(mode === 'service' || credits) && <>
          <div className="form-grid">
            <Form.Item name="monthly_limit" label={credits ? 'Credit/tháng' : personal ? 'Tín dụng (số bài/tháng)' : 'Số bài/tháng'} rules={[{ required: true, message: 'Nhập giới hạn theo tháng.' }]}><InputNumber min={0} max={maxLimit} precision={0} /></Form.Item>
            <Form.Item name="daily_limit" label={credits ? 'Credit/ngày' : 'Số bài/ngày'} rules={[{ required: !personal && !credits, message: 'Nhập giới hạn theo ngày.' }]}><InputNumber min={0} max={maxLimit} precision={0} placeholder={personal || credits ? 'Mặc định bằng hạn mức tháng' : undefined} /></Form.Item>
          </div>
          {!credits && <>
            <ResourceError error={catalog.error} onRetry={catalog.reload} />
            <Form.Item name="allowed_models" label="Model được phép" rules={[{ required: true, message: 'Chọn ít nhất một model.' }]}>
              <Select mode="multiple" showSearch={{ optionFilterProp: 'label' }} loading={catalog.loading}
                options={modelGroups} placeholder="Chọn model cho gói" notFoundContent="Chưa có model phù hợp" />
            </Form.Item>
          </>}
          <div className="form-grid">
            {credits && <Form.Item name="credit_value_vnd" label="Chi phí AI cho 1 Credit (đồng)"
              rules={[{ required: true, type: 'integer', min: 1, max: 1_000_000, message: 'Nhập số đồng từ 1 đến 1.000.000.' }]}>
              <InputNumber min={1} max={1_000_000} precision={0} />
            </Form.Item>}
            <Form.Item name="max_length" label="Độ dài tối đa (từ)"><InputNumber min={personal || credits ? 600 : 1} max={25000} precision={0} /></Form.Item>
          </div>
          {credits && <p className="muted">Khách tự chọn model đang bật có key dịch vụ và bảng giá. CRM tạm giữ theo độ dài bài và chỉ trừ phí AI phát sinh, kể cả lần thử lại và bài lỗi có tính phí.</p>}
          <div className="form-grid">
            <Form.Item name="active_from" label="Bắt đầu hiệu lực (giờ VN)"><DateTimeField /></Form.Item>
            <Form.Item name="active_until" label="Hết hạn (giờ VN)"><DateTimeField /></Form.Item>
          </div>
        </>}
        <Form.Item name="notes" label="Ghi chú"><Input.TextArea rows={2} /></Form.Item>
      </Form>
    </Modal>
  </>;
}
