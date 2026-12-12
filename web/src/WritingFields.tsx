import type { ReactNode } from 'react';
import { Checkbox, Form, Input, InputNumber, Select } from 'antd';

const options = (values: string[]) => values.map(value => ({ value, label: value }));
const toneOptions = options(['Thân thiện', 'Chuyên nghiệp', 'Tư vấn', 'Thuyết phục', 'Trang trọng', 'Hài hước']);
const styleOptions = options(['Hướng dẫn', 'SEO', 'Chuyên gia', 'Kể chuyện', 'Danh sách', 'Tin tức']);

export function WritingFields({ children, maxWords }: { children?: ReactNode; maxWords?: number | null }) {
  const limit = Math.max(600, Math.min(2500, maxWords ?? 2500));
  const lengthLabel = limit === 600 ? 'Độ dài (600 từ)' : `Độ dài (600–${limit} từ)`;
  return <>
    <div className="schedule-form-grid">
      <Form.Item name="keyword" label="Từ khóa" rules={[{ required: true, whitespace: true, message: 'Nhập từ khóa.' }]}>
        <Input maxLength={500} placeholder="Ví dụ: dịch vụ thiết kế website" />
      </Form.Item>
      <Form.Item name="length" label={lengthLabel} rules={[
        { required: true, message: limit === 600 ? 'Nhập 600 từ.' : `Nhập từ 600 đến ${limit} từ.` },
        { type: 'integer', min: 600, max: limit, message: limit === 600 ? 'Gói chỉ cho phép bài 600 từ.' : `Độ dài phải là số nguyên từ 600 đến ${limit} từ.` },
      ]}><InputNumber step={1} changeOnBlur={false} /></Form.Item>
      <Form.Item name="tone" label="Giọng văn" rules={[{ required: true, message: 'Chọn giọng văn.' }]}>
        <Select options={toneOptions} placeholder="Chọn giọng văn" />
      </Form.Item>
      <Form.Item name="style" label="Phong cách" rules={[{ required: true, message: 'Chọn phong cách.' }]}>
        <Select options={styleOptions} placeholder="Chọn phong cách" />
      </Form.Item>
    </div>
    {children}
    <Form.Item name="use_research" valuePropName="checked"><Checkbox>Sử dụng dữ liệu tìm kiếm để hỗ trợ viết bài</Checkbox></Form.Item>
    <Form.Item name="instructions" label="Hướng dẫn thêm"><Input.TextArea rows={4} maxLength={4000} showCount placeholder="Yêu cầu bổ sung cho bài viết" /></Form.Item>
  </>;
}

export function OwnKeyFields({ label = 'API key riêng' }: { label?: string }) {
  return <>
    <Form.Item name="base_url" label="Base URL" preserve={false} rules={[
      { required: true, whitespace: true, message: 'Nhập Base URL của API.' },
      { type: 'url', message: 'Nhập URL hợp lệ.' },
      { pattern: /^https:\/\//i, message: 'Base URL phải dùng HTTPS.' },
    ]} extra="URL gốc của API, ví dụ https://api.example.com/v1. Bỏ phần /chat/completions.">
      <Input type="url" maxLength={500} autoComplete="off" placeholder="https://api.example.com/v1" />
    </Form.Item>
    <Form.Item name="keyAI" label={label} preserve={false} rules={[{ required: true, whitespace: true, message: 'Nhập API key riêng.' }]}>
      <Input.Password maxLength={2048} autoComplete="new-password" placeholder="Nhập API key của bạn" />
    </Form.Item>
  </>;
}
