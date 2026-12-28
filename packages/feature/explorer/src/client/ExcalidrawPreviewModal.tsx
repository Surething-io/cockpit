'use client';

import { useTranslation } from 'react-i18next';
import { ExcalidrawPreview } from './ExcalidrawPreview';
import { RenderedPreviewModal, type FilePreviewModalProps } from './RenderedPreviewModal';

export function ExcalidrawPreviewModal(props: FilePreviewModalProps) {
  const { t } = useTranslation();
  return (
    <RenderedPreviewModal {...props} viewLabel={t('common.preview')}>
      <ExcalidrawPreview content={props.content} className="h-full" />
    </RenderedPreviewModal>
  );
}
