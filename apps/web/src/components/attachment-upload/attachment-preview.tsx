import { FileOutlined } from "@ant-design/icons";
import { Image, Spin } from "antd";
import { useEffect, useEffectEvent, useState } from "react";

import { GetAttachmentSignedUrl } from "@/services/api/attachment";
import {
  ATTACHMENT_VISIBILITY,
  type IAttachment,
  type IAttachmentSignedUrl,
} from "@/services/types/attachment";

interface IAttachmentPreviewProps {
  attachment: IAttachment;
  getSignedUrl?: (attachment: IAttachment) => Promise<IAttachmentSignedUrl>;
}

const isImage = (mimeType: string) => mimeType.startsWith("image/");

const defaultGetSignedUrl = (attachment: IAttachment) =>
  GetAttachmentSignedUrl(attachment.id);

export const AttachmentPreview = ({
  attachment,
  getSignedUrl,
}: IAttachmentPreviewProps) => {
  if (!isImage(attachment.mimeType)) return <FileOutlined />;

  return (
    <ImagePreview
      key={JSON.stringify([
        attachment.id,
        attachment.mimeType,
        attachment.url,
        attachment.visibility,
        attachment.bizType,
        attachment.bizId,
      ])}
      attachment={attachment}
      getSignedUrl={getSignedUrl}
    />
  );
};

const ImagePreview = ({
  attachment,
  getSignedUrl,
}: IAttachmentPreviewProps) => {
  const isPublic = attachment.visibility === ATTACHMENT_VISIBILITY.PUBLIC;
  const [signedUrl, setSignedUrl] = useState<string>();
  const previewUrl = isPublic ? attachment.url : signedUrl;

  const requestSignedUrl = useEffectEvent((attachment: IAttachment) => {
    const request = getSignedUrl ?? defaultGetSignedUrl;

    return request(attachment);
  });

  useEffect(() => {
    if (isPublic) return;

    let cancelled = false;

    requestSignedUrl(attachment)
      .then(({ url }) => {
        if (!cancelled) setSignedUrl(url);
      })
      .catch(() => {
        if (!cancelled) setSignedUrl("");
      });

    return () => {
      cancelled = true;
    };
  }, [isPublic, getSignedUrl]);

  if (!isPublic && signedUrl === undefined) {
    return <Spin size="small" />;
  }

  if (!previewUrl) {
    return <FileOutlined />;
  }

  return (
    <Image
      src={previewUrl}
      alt={attachment.originalName}
      width={48}
      height={48}
      className="rounded object-cover"
      preview={{ mask: "预览" }}
    />
  );
};
