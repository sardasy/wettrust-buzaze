import { beforeEach, describe, expect, it, vi } from "vitest";

const existing = {
  id: "v-1",
  name: "기존업체",
  businessRegNo: "123-45-67890",
  businessRegNoDigits: "1234567890",
};

const vendorMock = vi.hoisted(() => ({
  findUnique: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  upsert: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: { vendor: vendorMock } }));

import { createVendor, VendorDuplicateError } from "@/modules/master";
import { createM7SessionToken, M7_DEMO_ACCOUNT } from "@/lib/m7-session";
import { POST } from "@/app/api/master/vendors/route";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PLN-MST-005 업체 등록 사업자번호 중복", () => {
  it("이미 등록된 사업자번호면 기존 업체를 수정하지 않고 VendorDuplicateError", async () => {
    vendorMock.findUnique.mockResolvedValue(existing);
    await expect(
      createVendor({ name: "새이름", businessRegNo: "1234567890" })
    ).rejects.toBeInstanceOf(VendorDuplicateError);
    expect(vendorMock.create).not.toHaveBeenCalled();
    expect(vendorMock.update).not.toHaveBeenCalled();
    expect(vendorMock.upsert).not.toHaveBeenCalled();
  });

  it("하이픈 표기가 달라도 같은 사업자번호로 판정", async () => {
    vendorMock.findUnique.mockResolvedValue(existing);
    await expect(createVendor({ name: "x", businessRegNo: "123 45 67890" })).rejects.toBeInstanceOf(VendorDuplicateError);
    expect(vendorMock.findUnique).toHaveBeenCalledWith({ where: { businessRegNoDigits: "1234567890" } });
  });

  it("신규 사업자번호는 create로 저장", async () => {
    vendorMock.findUnique.mockResolvedValue(null);
    vendorMock.create.mockResolvedValue({ ...existing, id: "v-2", name: "신규" });
    const v = await createVendor({ name: " 신규 ", businessRegNo: "222-33-44444" });
    expect(v.id).toBe("v-2");
    expect(vendorMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: "신규", businessRegNo: "222-33-44444", businessRegNoDigits: "2223344444" }),
    });
  });

  it("동시 등록으로 고유 제약(P2002)이 나도 VendorDuplicateError", async () => {
    vendorMock.findUnique.mockResolvedValue(null);
    vendorMock.create.mockRejectedValue(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));
    await expect(createVendor({ name: "x", businessRegNo: "2223344444" })).rejects.toBeInstanceOf(VendorDuplicateError);
  });

  it("API는 409 VENDOR_DUPLICATE와 기존 업체 정보를 돌려준다", async () => {
    vendorMock.findUnique.mockResolvedValue(existing);
    const token = createM7SessionToken(M7_DEMO_ACCOUNT.userId, M7_DEMO_ACCOUNT.role);
    const res = await POST(
      new Request("http://localhost/api/master/vendors", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `m7_session=${token}` },
        body: JSON.stringify({ name: "새이름", businessRegNo: "123-45-67890" }),
      }) as never
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({ code: "VENDOR_DUPLICATE", existingVendor: { id: "v-1", name: "기존업체" } });
    expect(vendorMock.create).not.toHaveBeenCalled();
  });
});
