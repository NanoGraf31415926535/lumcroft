//! Address checks that stop the reader from calling local or private hosts.
//!
//! A page that the user opens must not be able to make Lumcroft send a request
//! to loopback, to the local network, or to the cloud metadata service. The
//! check runs before the first request and on every redirect hop.

use std::net::{IpAddr, ToSocketAddrs};

use reqwest::header::{HeaderMap, AUTHORIZATION, COOKIE, PROXY_AUTHORIZATION};
use url::Url;

use crate::error::{Result, WebError};

/// Most redirects that one request may follow.
pub const MAX_REDIRECTS: usize = 5;

/// Check one address before a request, including its resolved IP addresses.
pub fn check_target(url: &Url) -> Result<()> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err(WebError::UnsupportedScheme);
    }
    let Some(host) = url.host_str() else {
        return Err(WebError::InvalidUrl {
            url: url.to_string(),
        });
    };
    check_name(url, host)?;

    let bare = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = bare.parse::<IpAddr>() {
        return check_ip(url, ip);
    }

    // A name that does not resolve is left to the request, which gives the
    // reader a clear "cannot reach" message. A name that resolves to any
    // refused address is stopped here.
    let port = url.port_or_known_default().unwrap_or(443);
    if let Ok(addresses) = (host, port).to_socket_addrs() {
        for address in addresses {
            check_ip(url, address.ip())?;
        }
    }
    Ok(())
}

/// Stop a redirect that would leave the public network, or that goes too far.
pub fn check_redirect(previous: &[Url], target: &Url) -> Result<()> {
    if previous.len() >= MAX_REDIRECTS {
        return Err(WebError::Blocked {
            url: target.to_string(),
            message: "it redirects too many times".to_string(),
        });
    }
    check_target(target)
}

/// Names that always point at the machine or the local network.
fn check_name(url: &Url, host: &str) -> Result<()> {
    let name = host.trim_end_matches('.').to_ascii_lowercase();
    let refused = name == "localhost"
        || name.ends_with(".localhost")
        || name.ends_with(".local")
        || name.ends_with(".internal");
    if refused {
        return Err(WebError::Blocked {
            url: url.to_string(),
            message: "it is a name for the local machine or the local network".to_string(),
        });
    }
    Ok(())
}

/// Refuse one IP address that is not on the public internet.
pub fn check_ip(url: &Url, ip: IpAddr) -> Result<()> {
    if allowed_ip(ip) {
        return Ok(());
    }
    Err(WebError::Blocked {
        url: url.to_string(),
        message: "it is a local, private or link local address, which Lumcroft never opens"
            .to_string(),
    })
}

/// True when the address is on the public internet.
pub fn allowed_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(address) => {
            let octets = address.octets();
            !(address.is_private()
                || address.is_loopback()
                || address.is_link_local()
                || address.is_broadcast()
                || address.is_documentation()
                || address.is_unspecified()
                || address.is_multicast()
                || octets[0] == 0
                || (octets[0] == 100 && (octets[1] & 0xC0) == 64)
                || (octets[0] == 192 && octets[1] == 0 && octets[2] == 0)
                || (octets[0] == 198 && (octets[1] & 0xFE) == 18)
                || octets[0] >= 240)
        }
        IpAddr::V6(address) => {
            if let Some(mapped) = address.to_ipv4_mapped() {
                return allowed_ip(IpAddr::V4(mapped));
            }
            let leading = address.segments()[0];
            !(address.is_loopback()
                || address.is_unspecified()
                || address.is_multicast()
                || (leading & 0xFE00) == 0xFC00
                || (leading & 0xFFC0) == 0xFE80)
        }
    }
}

/// Remove credentials that must not follow a redirect to another host.
pub fn carry_headers(previous: Option<&str>, next: Option<&str>, headers: &mut HeaderMap) {
    if previous == next {
        return;
    }
    headers.remove(AUTHORIZATION);
    headers.remove(COOKIE);
    headers.remove(PROXY_AUTHORIZATION);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(value: &str) -> Url {
        Url::parse(value).unwrap()
    }

    #[test]
    fn the_metadata_address_is_blocked() {
        let error = check_target(&url("http://169.254.169.254/latest/meta-data/")).unwrap_err();
        assert!(error.to_string().contains("not opened"), "{error}");
    }

    #[test]
    fn loopback_and_local_names_are_blocked() {
        for value in [
            "http://127.0.0.1:8080/admin",
            "http://[::1]:9200/",
            "http://localhost/",
            "http://reader.localhost/",
            "http://printer.local/",
            "http://db.internal/",
            "http://0.0.0.0:1420/",
        ] {
            assert!(
                check_target(&url(value)).is_err(),
                "{value} was not blocked"
            );
        }
    }

    #[test]
    fn private_ranges_are_blocked() {
        for value in [
            "http://10.0.0.1/",
            "http://192.168.1.1/",
            "http://172.16.0.1/",
            "http://100.64.0.1/",
            "http://198.18.0.1/",
            "http://[fc00::1]/",
            "http://[fe80::1]/",
            "http://[::ffff:127.0.0.1]/",
        ] {
            assert!(
                check_target(&url(value)).is_err(),
                "{value} was not blocked"
            );
        }
    }

    #[test]
    fn a_public_address_is_allowed() {
        assert!(check_target(&url("http://93.184.216.34/")).is_ok());
    }

    #[test]
    fn a_redirect_to_loopback_is_blocked() {
        let previous = vec![url("https://example.com/article")];
        let error = check_redirect(&previous, &url("http://127.0.0.1/")).unwrap_err();
        assert!(error.to_string().contains("not opened"), "{error}");
    }

    #[test]
    fn a_redirect_to_the_metadata_address_is_blocked() {
        let previous = vec![url("https://example.com/a"), url("https://example.com/b")];
        assert!(check_redirect(&previous, &url("http://169.254.169.254/")).is_err());
    }

    #[test]
    fn too_many_redirects_are_blocked() {
        let previous: Vec<Url> = (0..MAX_REDIRECTS)
            .map(|index| url(&format!("https://example.com/{index}")))
            .collect();
        assert!(check_redirect(&previous, &url("https://example.com/end")).is_err());
    }

    #[test]
    fn credentials_are_dropped_on_a_host_change() {
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, "Bearer secret".parse().unwrap());
        headers.insert(COOKIE, "session=1".parse().unwrap());
        headers.insert(PROXY_AUTHORIZATION, "Basic x".parse().unwrap());
        carry_headers(Some("a.example"), Some("b.example"), &mut headers);
        assert!(headers.is_empty());
    }

    #[test]
    fn credentials_stay_on_the_same_host() {
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, "Bearer secret".parse().unwrap());
        carry_headers(Some("a.example"), Some("a.example"), &mut headers);
        assert!(headers.contains_key(AUTHORIZATION));
    }
}
