use std::ffi::OsString;
use std::io::{self, Read, Write};
use zeroize::Zeroizing;

const SERVICE: &str = "Ocean Account";
const MAX_INPUT: u64 = 4096;

pub fn run() -> i32 {
    let args: Vec<_> = std::env::args_os().skip(2).collect();
    match execute(&args, io::stdin().lock(), io::stdout().lock()) {
        Ok(()) => 0,
        Err(keyring::Error::NoEntry) => 2,
        Err(_) => 1,
    }
}

fn execute(args: &[OsString], input: impl Read, mut output: impl Write) -> keyring::Result<()> {
    let [operation, slot] = args else {
        return Err(keyring::Error::Invalid(
            "arguments".into(),
            "helper operation".into(),
        ));
    };
    let slot = slot
        .to_str()
        .filter(|value| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or_else(|| keyring::Error::Invalid("slot".into(), "expected 64 hex digits".into()))?;
    let io_error = |error: io::Error| keyring::Error::PlatformFailure(Box::new(error));
    let read = || {
        let mut bytes = Zeroizing::new(Vec::new());
        input
            .take(MAX_INPUT + 1)
            .read_to_end(&mut bytes)
            .map_err(io_error)?;
        if bytes.is_empty() || bytes.len() as u64 > MAX_INPUT {
            return Err(keyring::Error::Invalid(
                "input".into(),
                "invalid size".into(),
            ));
        }
        Ok(bytes)
    };
    #[cfg(windows)]
    if operation == "unprotect-legacy" {
        return unprotect(&read()?, output).map_err(io_error);
    }
    let entry = keyring::Entry::new(SERVICE, slot)?;
    match operation.to_str() {
        Some("get") => {
            let secret = Zeroizing::new(entry.get_secret()?);
            output.write_all(&secret).map_err(io_error)?;
            output.flush().map_err(io_error)
        }
        Some("set") => entry.set_secret(&read()?),
        Some("delete") => match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error),
        },
        _ => Err(keyring::Error::Invalid(
            "operation".into(),
            "unknown operation".into(),
        )),
    }
}

#[cfg(windows)]
fn unprotect(input: &[u8], mut output: impl Write) -> io::Result<()> {
    use std::{ptr, slice};
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    use zeroize::Zeroize;

    let encrypted = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut decrypted = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };
    unsafe {
        if CryptUnprotectData(
            &encrypted,
            ptr::null_mut(),
            ptr::null(),
            ptr::null(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut decrypted,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        if decrypted.cbData == 0 {
            LocalFree(decrypted.pbData.cast());
            return Ok(());
        }
        let bytes = slice::from_raw_parts_mut(decrypted.pbData, decrypted.cbData as usize);
        let result = output.write_all(bytes).and_then(|()| output.flush());
        bytes.zeroize();
        LocalFree(decrypted.pbData.cast());
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_slots_and_payloads() {
        assert!(execute(&["get".into(), "invalid".into()], &[][..], io::sink()).is_err());
        let args = ["set".into(), "a".repeat(64).into()];
        assert!(execute(&args, &[][..], io::sink()).is_err());
        assert!(execute(&args, &vec![0; MAX_INPUT as usize + 1][..], io::sink()).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn round_trips_through_windows_credential_manager() {
        let mut entropy = [0; 32];
        getrandom::fill(&mut entropy).unwrap();
        let slot: String = entropy.iter().map(|byte| format!("{byte:02x}")).collect();
        let args = |operation: &str| [operation.into(), slot.clone().into()];
        let secret: &[u8] = b"session\0\xff";
        assert!(matches!(
            execute(&args("get"), &[][..], io::sink()),
            Err(keyring::Error::NoEntry)
        ));
        execute(&args("set"), secret, io::sink()).unwrap();
        let mut loaded = Vec::new();
        let read = execute(&args("get"), &[][..], &mut loaded);
        execute(&args("delete"), &[][..], io::sink()).unwrap();
        read.unwrap();
        assert_eq!(loaded, secret);
        assert!(matches!(
            execute(&args("get"), &[][..], io::sink()),
            Err(keyring::Error::NoEntry)
        ));
    }
}
