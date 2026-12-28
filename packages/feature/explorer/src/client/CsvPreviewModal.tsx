'use client';

import { useTranslation } from 'react-i18next';
import { CsvTableView } from './CsvTableView';
import { RenderedPreviewModal, type FilePreviewModalProps } from './RenderedPreviewModal';

export function CsvPreviewModal(props: FilePreviewModalProps) {
  const { t } = useTranslation();
  return (
    <RenderedPreviewModal {...props} viewLabel={t('csv.table')}>
      <CsvTableView content={props.content} filePath={props.filePath} className="h-full" />
    </RenderedPreviewModal>
  );
}
