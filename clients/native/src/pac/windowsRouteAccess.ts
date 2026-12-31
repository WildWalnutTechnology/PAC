// Win32-OpenSSH checks the owner and the DACL. Node's mode/chmod on Windows
// only controls the read-only attribute, even on files created with "wx".
const OWNER_AND_DACL = 0x5;
const PROTECTED_DACL = 0x80000004;
const SE_DACL_PROTECTED = 0x1000;
const SE_FILE_OBJECT = 1;
const FILE_ALL_ACCESS = 0x1f01ff;
const INHERIT_FILES_AND_DIRECTORIES = 0x3;

function requireSuccess(ok: unknown): asserts ok {
  if (!ok) throw new Error("Cannot secure PAC SSH files.");
}

async function bindWindowsRouteAccess() {
  const koffi = await import("koffi");
  const api = koffi.load("advapi32.dll");
  const free = koffi.load("kernel32.dll").func("void * __stdcall LocalFree(void *)");
  const tokenInfo = api.func(
    "int __stdcall GetTokenInformation(intptr_t, int, void *, uint32_t, _Out_ uint32_t *)",
  );
  const copySid = api.func("int __stdcall CopySid(uint32_t, void *, void *)");
  const equalSid = api.func("int __stdcall EqualSid(void *, void *)");
  const initAcl = api.func("int __stdcall InitializeAcl(void *, uint32_t, uint32_t)");
  const allow = api.func(
    "int __stdcall AddAccessAllowedAceEx(void *, uint32_t, uint32_t, uint32_t, void *)",
  );
  const read = api.func(
    "uint32_t __stdcall GetNamedSecurityInfoW(str16, int, uint32_t, _Out_ void **, void *, _Out_ void **, void *, _Out_ void **)",
  );
  const set = api.func(
    "uint32_t __stdcall SetNamedSecurityInfoW(str16, int, uint32_t, void *, void *, void *, void *)",
  );
  const control = api.func(
    "int __stdcall GetSecurityDescriptorControl(void *, _Out_ uint16_t *, _Out_ uint32_t *)",
  );
  const getAce = api.func("int __stdcall GetAce(void *, uint32_t, _Out_ void **)");

  // GetCurrentProcessToken(), TokenUser. Copy the SID out of TOKEN_USER before
  // releasing its backing buffer. SECURITY_MAX_SID_SIZE is 68 bytes.
  const token = Buffer.alloc(128);
  const user = Buffer.alloc(68);
  requireSuccess(tokenInfo(-4, 1, token, token.length, [0]));
  requireSuccess(copySid(user.length, user, koffi.decode(token, "void *")));
  const makeAcl = (flags: number) => {
    const acl = Buffer.alloc(128);
    const revision = 2;
    requireSuccess(initAcl(acl, acl.length, revision));
    requireSuccess(allow(acl, revision, flags, FILE_ALL_ACCESS, user));
    return acl;
  };
  const directoryAcl = makeAcl(INHERIT_FILES_AND_DIRECTORIES);
  const fileAcl = makeAcl(0);

  function matches(path: string, directory: boolean) {
    const owner = [null],
      dacl = [null],
      descriptor = [null];
    requireSuccess(
      read(path, SE_FILE_OBJECT, OWNER_AND_DACL, owner, null, dacl, null, descriptor) === 0,
    );
    try {
      requireSuccess(owner[0] && equalSid(owner[0], user));
      const flags = [0];
      requireSuccess(control(descriptor[0], flags, [0]));
      if (!(flags[0]! & SE_DACL_PROTECTED) || !dacl[0]) return false;
      // ACL.AceCount, followed by one ACCESS_ALLOWED_ACE (header, mask, SID).
      const ace: [bigint | null] = [null];
      if (koffi.decode(dacl[0], 4, "uint16_t") !== 1) return false;
      requireSuccess(getAce(dacl[0], 0, ace) && ace[0]);
      return (
        koffi.decode.uint8(ace[0]) === 0 &&
        koffi.decode.uint8(ace[0] + 1n) === (directory ? INHERIT_FILES_AND_DIRECTORIES : 0) &&
        koffi.decode.uint32(ace[0] + 4n) === FILE_ALL_ACCESS &&
        Boolean(equalSid(ace[0] + 8n, user))
      );
    } finally {
      free(descriptor[0]);
    }
  }

  return {
    protect(path: string, directory: boolean) {
      if (matches(path, directory)) return;
      requireSuccess(
        set(
          path,
          SE_FILE_OBJECT,
          PROTECTED_DACL,
          null,
          null,
          directory ? directoryAcl : fileAcl,
          null,
        ) === 0,
      );
      requireSuccess(matches(path, directory));
    },
    verifyFile(path: string) {
      requireSuccess(matches(path, false));
    },
  };
}

let access: ReturnType<typeof bindWindowsRouteAccess> | undefined;
export function windowsRouteAccess() {
  return (access ??= bindWindowsRouteAccess().catch((cause: unknown) => {
    access = undefined;
    throw cause;
  }));
}
