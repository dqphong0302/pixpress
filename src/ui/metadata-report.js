const labels = {
  credentials: 'Nguồn gốc',
  ai: 'Dấu vết AI',
  location: 'Vị trí',
  device: 'Thiết bị',
  other: 'Metadata',
  color: 'Màu sắc'
};
const order = Object.keys(labels);

function renderFindings(list, report) {
  list.replaceChildren();
  const findings = [...(report?.findings || [])];
  findings.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  for (const { group, label, detail } of findings) {
    const row = document.createElement('li');
    row.className = `px-meta-item px-meta-item--${group}`;
    const tag = document.createElement('span');
    tag.className = 'px-meta-tag';
    tag.textContent = labels[group];
    const name = document.createElement('span');
    name.className = 'px-meta-label';
    name.textContent = label;
    row.append(tag, name);
    if (detail) {
      const description = document.createElement('span');
      description.className = 'px-meta-detail';
      description.textContent = detail;
      row.append(description);
    }
    list.append(row);
  }
}

function statusText(report) {
  if (!report) return 'Đang kiểm tra…';
  const count = report.findings.filter(finding => finding.group !== 'color').length;
  if (report.partial) return count ? `${count} mục · Kiểm tra một phần` : 'Kiểm tra một phần';
  return count ? `${count} mục tìm thấy` : 'Chưa thấy dữ liệu cần xóa';
}

const byId = id => document.getElementById(id);

export function renderMetadataReport(item) {
  const original = item.meta;
  const output = item.status === 'done' ? item.result?.outputMeta : null;
  const found = report => report.findings.filter(finding => finding.group !== 'color').length;
  byId('metaSummary').textContent = item.status === 'error' ? 'Không xuất được ảnh'
    : original && output ? `Ảnh gốc ${found(original)} mục → ảnh xuất ${found(output)} mục` : 'Đang kiểm tra…';
  byId('metaStatus').textContent = statusText(original);
  byId('outputMetaStatus').textContent = item.status === 'error' ? 'Không xuất được ảnh' : statusText(output);
  renderFindings(byId('metaList'), original);
  renderFindings(byId('outputMetaList'), output);
  byId('metaDetails').hidden = !original?.findings.length;
  byId('outputMetaDetails').hidden = !output?.findings.length;
}
