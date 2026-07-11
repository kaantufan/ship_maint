import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

interface UseCreateQueryModalOptions {
    enabled?: boolean;
    onOpen?: () => void;
    onClose?: () => void;
}

/**
 * Keeps a create modal in sync with the `?create=true` deep-link contract.
 * Regular button-driven opens remain local, while URL-driven opens follow
 * browser back/forward navigation and remove only the create query on close.
 */
export function useCreateQueryModal({
    enabled = true,
    onOpen,
    onClose,
}: UseCreateQueryModalOptions = {}) {
    const [searchParams, setSearchParams] = useSearchParams();
    const createRequested = enabled && searchParams.get('create') === 'true';
    const [isOpen, setIsOpen] = useState(createRequested);
    const openedFromQueryRef = useRef(false);
    const onOpenRef = useRef(onOpen);
    const onCloseRef = useRef(onClose);

    useEffect(() => {
        onOpenRef.current = onOpen;
        onCloseRef.current = onClose;
    }, [onClose, onOpen]);

    useEffect(() => {
        if (createRequested) {
            if (!openedFromQueryRef.current) {
                openedFromQueryRef.current = true;
                onOpenRef.current?.();
            }
            setIsOpen(true);
            return;
        }

        if (openedFromQueryRef.current) {
            openedFromQueryRef.current = false;
            setIsOpen(false);
            onCloseRef.current?.();
        }
    }, [createRequested]);

    const open = useCallback(() => {
        openedFromQueryRef.current = false;
        setIsOpen(true);
    }, []);

    const close = useCallback(() => {
        openedFromQueryRef.current = false;
        setIsOpen(false);
        onCloseRef.current?.();

        if (searchParams.get('create') === 'true') {
            const nextSearchParams = new URLSearchParams(searchParams);
            nextSearchParams.delete('create');
            setSearchParams(nextSearchParams, { replace: true });
        }
    }, [searchParams, setSearchParams]);

    return { isOpen, open, close };
}
