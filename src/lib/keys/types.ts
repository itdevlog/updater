/** Safe SSH key metadata returned by `/api/keys`; never includes key material. */
export interface KeyMetadataDto {
  name: string;
  keyType: string | null;
  size: number;
  modifiedAt: number;
  hasPassphrase: boolean;
}
